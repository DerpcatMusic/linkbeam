import { clientInfoFromRequest } from "@lib/client-info";
import { resolveConsent, type ConsentState } from "@lib/consent";
import type { HandoffStatus, TrafficQuality } from "@lib/types";

/**
 * Well-known cloud, VPS, hosting, and datacenter ASNs.
 * Strictly excludes residential and mobile consumer ISPs (and social app proxies).
 */
const DATACENTER_ASNS = new Set<number>([
  16509,  // Amazon AWS
  14618,  // Amazon AES
  8987,   // Amazon EU
  15169,  // Google Cloud / Google LLC
  396982, // Google Cloud
  8075,   // Microsoft Azure
  8068,   // Microsoft Corp Cloud
  14061,  // DigitalOcean
  24940,  // Hetzner Online
  16276,  // OVH SAS
  63949,  // Akamai Connected Cloud (Linode)
  20473,  // Vultr / Choopa / Constant
  9009,   // M247 Europe
  60781,  // LeaseWeb Netherlands
  16265,  // LeaseWeb
  28753,  // LeaseWeb Germany
  31898,  // Oracle Cloud
  45102,  // Alibaba Cloud
  37963,  // Alibaba Cloud CN
  12876,  // Scaleway / Online SAS
  51167,  // Contabo GmbH
  40021,  // Contabo US
  19994,  // Rackspace
  36351,  // SoftLayer / IBM Cloud
  54825,  // Equinix Metal / Packet
  212238, // Datacamp Limited
  60068,  // Datacamp / CDN77
  13335,  // Cloudflare egress / Warp
  198093, // Mullvad / Hosting
  39351,  // 31173 Services (Mullvad)
  206092, // IPXO / VPN hosting
  46562,  // Total Server Solutions / Performive
  53667,  // FranTech / BuyVM
  29802,  // HIVELOCITY
  30633   // Leaseweb USA
]);

const DATACENTER_ORG_PATTERN =
  /\b(?:amazon(?:\s+(?:data|technologies|web\s+services|aws))?|google\s+cloud|microsoft\s+azure|digitalocean|hetzner|ovh(?:\s+sas)?|linode|akamai\s+connected\s+cloud|vultr|choopa|m247|leaseweb|oracle\s+cloud|alibaba\s+cloud|scaleway|contabo|rackspace|softlayer|equinix\s+metal|datacamp\s+limited|hostinger|upcloud|kamatera|ionos\s+se|buyvm|frantech)\b/i;

export function isDatacenterAsn(asn?: string | number | null, asOrg?: string | null): boolean {
  if (asn !== undefined && asn !== null && asn !== "") {
    const parsed = typeof asn === "number" ? asn : Number(String(asn).replace(/^AS/i, "").trim());
    if (Number.isInteger(parsed) && DATACENTER_ASNS.has(parsed)) {
      return true;
    }
  }
  if (asOrg && DATACENTER_ORG_PATTERN.test(asOrg)) {
    return true;
  }
  return false;
}

/**
 * Returns UTC offset in minutes matching JS Date#getTimezoneOffset() sign convention
 * (UTC - local; e.g. America/New_York EST = +300, Europe/Berlin CET = -60).
 */
function ianaJsOffsetMinutes(timeZone: string, at = new Date()): number | null {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      timeZoneName: "shortOffset"
    }).formatToParts(at);
    const tzName = parts.find((part) => part.type === "timeZoneName")?.value ?? "";
    if (tzName === "GMT" || tzName === "UTC") return 0;
    const match = tzName.match(/^(?:GMT|UTC)([+-])(\d{1,2})(?::?(\d{2}))?$/);
    if (!match) return null;
    const sign = match[1] === "+" ? 1 : -1;
    const hours = Number(match[2]);
    const minutes = Number(match[3] ?? "0");
    // GMT+2 => local is UTC+120 => JS getTimezoneOffset() is -120
    return -(sign * (hours * 60 + minutes));
  } catch {
    return null;
  }
}

export function isTimezoneMismatch(cfTimezone?: string | null, clientTz?: string | null): boolean {
  const edgeTz = cfTimezone?.trim();
  const browserTz = clientTz?.trim();
  if (!edgeTz || !browserTz) return false;
  if (edgeTz.toLowerCase() === browserTz.toLowerCase()) return false;

  const edgeOffset = ianaJsOffsetMinutes(edgeTz);
  if (edgeOffset === null) return false;

  let clientOffset: number | null = null;
  if (/^-?\d{1,4}$/.test(browserTz)) {
    const numeric = Number(browserTz);
    if (Number.isFinite(numeric) && numeric >= -840 && numeric <= 840) {
      clientOffset = numeric;
    }
  } else {
    clientOffset = ianaJsOffsetMinutes(browserTz);
  }

  if (clientOffset === null) return false;
  // Require >= 180 minutes (3 hours) divergence to avoid DST edge / border false positives.
  return Math.abs(edgeOffset - clientOffset) >= 180;
}

export function classifyTrafficQuality(
  request: Request,
  clientTz?: string,
  consent?: ConsentState
): TrafficQuality {
  const consentState = consent ?? resolveConsent(request);
  const info = clientInfoFromRequest(request);

  if (isDatacenterAsn(info.asn, info.asOrganization)) {
    return "datacenter";
  }
  if (consentState.gpc) {
    return "gpc_limited";
  }
  if (consentState.isEu && !consentState.allowPersistentCookies) {
    return "eu_anon";
  }
  if (isTimezoneMismatch(info.timezone, clientTz)) {
    return "tz_mismatch";
  }
  return "clean";
}

export interface IntentScoreInput {
  dwellMs?: number;
  audioMs?: number;
  audioPlayed?: boolean;
  handoffStatus?: HandoffStatus | string;
  isRepeat?: boolean;
  trafficQuality?: TrafficQuality;
}

export function computeIntentScore(input: IntentScoreInput): number {
  const quality = input.trafficQuality ?? "clean";
  if (quality === "datacenter") return 0;

  const dwellMs = Math.max(0, input.dwellMs ?? 0);
  const audioMs = Math.max(0, input.audioMs ?? 0);
  const audioPlayed = Boolean(input.audioPlayed || audioMs > 0);
  const handoffStatus = input.handoffStatus ?? "";

  // Sub-600ms tap with no audio and no confirmed native app handoff is a likely misclick.
  if (dwellMs > 0 && dwellMs < 600 && !audioPlayed && handoffStatus !== "app_opened") {
    return 15;
  }

  let score = quality === "tz_mismatch" ? 25 : 40;

  if (dwellMs >= 15_000) score += 15;
  else if (dwellMs >= 5_000) score += 10;
  else if (dwellMs >= 2_000) score += 5;

  if (audioMs >= 10_000) score += 30;
  else if (audioMs >= 3_000) score += 20;
  else if (audioPlayed) score += 10;

  if (handoffStatus === "app_opened") score += 25;
  else if (handoffStatus === "web_direct") score += 10;
  else if (handoffStatus === "web_fallback") score += 5;
  else if (handoffStatus === "bounced") score -= 15;

  if (input.isRepeat) score += 10;

  return Math.max(0, Math.min(100, Math.round(score)));
}

/**
 * Converts a 0-100 intent score into a 0.5x-2.5x multiplier for value-based CAPI bidding.
 */
export function intentValueMultiplier(intentScore: number): number {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(intentScore) ? intentScore : 0));
  return Math.round((0.5 + (clamped / 100) * 2) * 100) / 100;
}

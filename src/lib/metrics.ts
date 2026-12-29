import { newId } from "@lib/id";
import type { RuntimeEnv } from "@lib/runtime";
import { trackingAttribution, trackingCookies, visitorIdFromRequest, type ResolvedTrackingCookies, type TrackingAttribution } from "@lib/tracking";
import { clientInfoFromRequest } from "@lib/client-info";

export type MetricKind = "view" | "click" | "presave" | "subscribe";

export interface RecordMetricEventInput {
  linkId: string;
  kind: MetricKind;
  platform?: string;
  request: Request;
  cookies?: Record<string, string> | ResolvedTrackingCookies;
  eventId?: string;
  qualified?: boolean;
}

export interface RecordMetricEventResult {
  inserted: boolean;
  taps: number;
}

function resolveVisitorToken(request: Request, cookies?: RecordMetricEventInput["cookies"]): string {
  // Prefer durable first-party _dg_vid (externalId) over _fbp for cross-release visitor identity.
  if (cookies) {
    if ("externalId" in cookies && cookies.externalId) return cookies.externalId;
    if ("_dg_vid" in cookies && cookies._dg_vid) return cookies._dg_vid;
  }
  const fromCookie = visitorIdFromRequest(request);
  if (fromCookie) return fromCookie;
  if (cookies) {
    if ("fbp" in cookies && cookies.fbp) return cookies.fbp;
    if ("_fbp" in cookies && cookies._fbp) return cookies._fbp;
  }
  return trackingCookies(request).fbp ?? "";
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function visitorHashFromRequest(request: Request, cookies?: RecordMetricEventInput["cookies"]): Promise<string> {
  const token = resolveVisitorToken(request, cookies);
  if (!token) return "";
  return sha256Hex(token);
}

function providedAttribution(cookies?: RecordMetricEventInput["cookies"]): TrackingAttribution {
  if (cookies && "attribution" in cookies && typeof cookies.attribution === "object" && cookies.attribution) return cookies.attribution;
  return {};
}

export async function recordMetricEvent(env: RuntimeEnv, input: RecordMetricEventInput): Promise<RecordMetricEventResult> {
  const { linkId, kind, platform = "", request, cookies } = input;
  const qualified = input.qualified ?? true;
  const eventId = qualified ? (input.eventId?.trim() ?? "") : "";
  const url = new URL(request.url);
  const cf = (request as Request & { cf?: { country?: string } }).cf;
  const country = cf?.country ?? "";
  const utmSource = url.searchParams.get("utm_source") ?? "";
  const attribution = { ...trackingAttribution(request), ...providedAttribution(cookies) };
  const utmCampaign = attribution.utmCampaign ?? url.searchParams.get("utm_campaign") ?? "";
  const utmMedium = attribution.utmMedium ?? url.searchParams.get("utm_medium") ?? "";
  const utmContent = attribution.utmContent ?? url.searchParams.get("utm_content") ?? "";
  const utmTerm = attribution.utmTerm ?? url.searchParams.get("utm_term") ?? "";
  const fbclidHash = attribution.fbclid ? await sha256Hex(attribution.fbclid) : "";
  const visitorHash = await visitorHashFromRequest(request, cookies);
  const clientInfo = clientInfoFromRequest(request);
  const day = new Date().toISOString().slice(0, 10);

  const bindings = [
    newId("met"),
    day,
    linkId,
    kind,
    platform,
    country,
    attribution.utmSource ?? utmSource,
    utmMedium,
    utmCampaign,
    utmContent,
    utmTerm,
    visitorHash,
    fbclidHash,
    attribution.adId ?? "",
    attribution.adsetId ?? "",
    attribution.campaignId ?? "",
    attribution.placement ?? "",
    attribution.referrer ?? "",
    attribution.landingPath ?? url.pathname,
    clientInfo.deviceType,
    clientInfo.browserName,
    clientInfo.browserVersion,
    clientInfo.osName,
    clientInfo.osVersion,
    clientInfo.screenResolution,
    clientInfo.viewportSize,
    clientInfo.language,
    clientInfo.colo,
    clientInfo.region,
    clientInfo.city,
    clientInfo.asn,
    clientInfo.asOrganization,
    clientInfo.timezone,
    clientInfo.httpProtocol,
    eventId,
    qualified ? 1 : 0,
    1
  ];

  if (eventId) {
    const row = await env.DB.prepare(
      `INSERT INTO metric_events (
         id, day, link_id, kind, platform, country,
         utm_source, utm_medium, utm_campaign, utm_content, utm_term,
         visitor_hash, fbclid_hash, ad_id, adset_id, campaign_id, placement, referrer, landing_path,
         device_type, browser_name, browser_version, os_name, os_version, screen_resolution, viewport_size, language,
         cf_colo, region, city, asn, as_organization, timezone, http_protocol,
         event_id, qualified, taps
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(link_id, kind, event_id) WHERE event_id != ''
       DO UPDATE SET taps = taps + 1
       RETURNING taps`
    )
      .bind(...bindings)
      .first<{ taps: number }>();
    const taps = Number(row?.taps ?? 1);
    return { inserted: taps === 1, taps };
  }

  await env.DB.prepare(
    `INSERT INTO metric_events (
       id, day, link_id, kind, platform, country,
       utm_source, utm_medium, utm_campaign, utm_content, utm_term,
       visitor_hash, fbclid_hash, ad_id, adset_id, campaign_id, placement, referrer, landing_path,
       device_type, browser_name, browser_version, os_name, os_version, screen_resolution, viewport_size, language,
       cf_colo, region, city, asn, as_organization, timezone, http_protocol,
       event_id, qualified, taps
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(...bindings)
    .run();

  return { inserted: qualified, taps: 1 };
}

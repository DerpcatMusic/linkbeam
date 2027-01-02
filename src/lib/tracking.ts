import { newId } from "@lib/id";
import { logCapiResult } from "@lib/capi-log";
import { isBot } from "@lib/bots";
import { resolveConsent, type ConsentState } from "@lib/consent";
import { effectiveLinkMode } from "@lib/effective-mode";
import { dispatchGa4Event, dispatchTikTokEvent } from "@lib/ad-networks";
import { getMetaAccessToken, getMetaApiVersion, getMetaConversionValue, getMetaCurrency, getMetaPixelId } from "@lib/settings";
import { classifyTrafficQuality, intentValueMultiplier } from "@lib/traffic-quality";
import type { RuntimeEnv } from "@lib/runtime";
import { platformLabels, type AdNetwork, type Platform, type SmartLink, type TrafficQuality } from "@lib/types";

export type EventKind = "view" | "click" | "presave" | "subscribe";

export interface QueuedMetaEvent {
  eventName: string;
  eventId: string;
  eventTime: number;
  actionSource: "website";
  eventSourceUrl: string;
  userAgent?: string;
  ip?: string;
  fbp?: string;
  fbc?: string;
  ttp?: string;
  externalId?: string;
  hashedEmail?: string;
  hashedCountry?: string;
  hashedCity?: string;
  hashedState?: string;
  hashedZip?: string;
  referrer?: string;
  attribution?: TrackingAttribution;
  linkId: string;
  slug: string;
  isrc?: string;
  trackTitle: string;
  artistName: string;
  platform?: string;
  device?: DeviceHints;
  action?: string;
  linkType?: "pre_release" | "post_release";
  cta?: string;
  value?: number;
  currency?: string;
  metaLdu?: boolean;
  trafficQuality?: TrafficQuality;
  intentScore?: number;
  valueMultiplier?: number;
}

export interface SendMetaBatchResult {
  status: "sent" | "failed";
  retryable?: boolean;
  httpStatus?: number;
  metaTraceId?: string;
  eventsReceived?: number;
  messages?: unknown[];
  errorMessage?: string;
}

export interface ConversionQueueMessage {
  kind: EventKind | string;
  event: QueuedMetaEvent;
  queuedAt: number;
  testEventCode?: string;
}

export interface DeviceHints {
  brands?: string;
  mobile?: string;
  platform?: string;
  platformVersion?: string;
  model?: string;
  fullVersionList?: string;
  acceptLanguage?: string;
  screenResolution?: string;
  viewportSize?: string;
  devicePixelRatio?: string;
  timezoneOffset?: string;
  browserLanguage?: string;
}

const META_COOKIE_MAX_AGE = 7776000;
export const VISITOR_COOKIE_MAX_AGE = 31536000; // 365 days for Safari ITP first-party durability
const ATTRIBUTION_COOKIE_MAX_AGE = 2592000;
const DSP_COOKIE_MAX_AGE = 15552000;
const VISITOR_COOKIE_NAME = "_dg_vid";
const ATTRIBUTION_COOKIE_NAME = "_dg_attr";
export const DSP_COOKIE_NAME = "_dg_dsp";

const VALID_PLATFORMS = new Set<string>(Object.keys(platformLabels));

export function preferredPlatformFromRequest(request: Request): Platform | undefined {
  const cookies = parseCookies(request.headers.get("cookie") ?? "");
  const raw = cookies[DSP_COOKIE_NAME]?.trim();
  return raw && VALID_PLATFORMS.has(raw) ? (raw as Platform) : undefined;
}

export function preferredPlatformCookie(platform: Platform): TrackingCookie {
  return {
    name: DSP_COOKIE_NAME,
    value: platform,
    maxAge: DSP_COOKIE_MAX_AGE,
    httpOnly: false
  };
}

export function visitorIdFromRequest(request: Request): string | undefined {
  const cookies = parseCookies(request.headers.get("cookie") ?? "");
  return cookies[VISITOR_COOKIE_NAME] || undefined;
}

const STANDARD_META_EVENTS = new Set([
  "AddPaymentInfo",
  "AddToCart",
  "AddToWishlist",
  "CompleteRegistration",
  "Contact",
  "CustomizeProduct",
  "Donate",
  "FindLocation",
  "InitiateCheckout",
  "Lead",
  "PageView",
  "Purchase",
  "Schedule",
  "Search",
  "StartTrial",
  "SubmitApplication",
  "Subscribe",
  "ViewContent"
]);

const EVENT_ID_PATTERN = /^[A-Za-z0-9_.:-]{8,160}$/;

export const TRACKING_QUERY_PARAMS = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "utm_term",
  "ad_id",
  "adset_id",
  "campaign_id",
  "placement",
  "fbclid",
  "ttclid",
  "gclid",
  "wbraid",
  "gbraid",
  "sccid",
  "ScCid",
  "rdt_cid"
] as const;

type TrackingQueryParam = typeof TRACKING_QUERY_PARAMS[number];

const ATTRIBUTION_KEYS: Record<TrackingQueryParam, keyof TrackingAttribution> = {
  utm_source: "utmSource",
  utm_medium: "utmMedium",
  utm_campaign: "utmCampaign",
  utm_content: "utmContent",
  utm_term: "utmTerm",
  ad_id: "adId",
  adset_id: "adsetId",
  campaign_id: "campaignId",
  placement: "placement",
  fbclid: "fbclid",
  ttclid: "ttclid",
  gclid: "gclid",
  wbraid: "wbraid",
  gbraid: "gbraid",
  sccid: "sccid",
  ScCid: "sccid",
  rdt_cid: "rdtCid"
};

export interface TrackingAttribution {
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmContent?: string;
  utmTerm?: string;
  adId?: string;
  adsetId?: string;
  campaignId?: string;
  placement?: string;
  fbclid?: string;
  ttclid?: string;
  gclid?: string;
  wbraid?: string;
  gbraid?: string;
  sccid?: string;
  rdtCid?: string;
  ttp?: string;
  referrer?: string;
  landingPath?: string;
}

export interface TrackingCookie {
  name: string;
  value: string;
  maxAge?: number;
  httpOnly?: boolean;
}

export interface ResolvedTrackingCookies {
  fbp?: string;
  fbc?: string;
  ttp?: string;
  externalId?: string;
  attribution?: TrackingAttribution;
}

export function detectClickNetwork(attribution?: TrackingAttribution): { network: AdNetwork; clickId?: string } {
  if (!attribution) return { network: "organic" };
  if (attribution.fbclid) return { network: "meta", clickId: attribution.fbclid };
  if (attribution.ttclid) return { network: "tiktok", clickId: attribution.ttclid };
  if (attribution.gclid) return { network: "google", clickId: attribution.gclid };
  if (attribution.wbraid) return { network: "google", clickId: attribution.wbraid };
  if (attribution.gbraid) return { network: "google", clickId: attribution.gbraid };
  if (attribution.sccid) return { network: "snap", clickId: attribution.sccid };
  if (attribution.rdtCid) return { network: "reddit", clickId: attribution.rdtCid };

  const source = attribution.utmSource?.toLowerCase() ?? "";
  if (source === "meta" || source === "facebook" || source === "instagram" || source === "ig" || source === "fb") {
    return { network: "meta" };
  }
  if (source === "tiktok" || source === "tt") return { network: "tiktok" };
  if (source === "google" || source === "youtube" || source === "yt") return { network: "google" };
  if (source === "snap" || source === "snapchat") return { network: "snap" };
  if (source === "reddit") return { network: "reddit" };
  return { network: "organic" };
}

export function createEventId(kind: EventKind, link: SmartLink, platform?: string): string {
  return `${kind}_${link.id}_${platform ?? "page"}_${newId("evt").slice(4)}`;
}

export function eventIdFromRequest(request: Request, fallback: string): string {
  const eventId = new URL(request.url).searchParams.get("eid")?.trim();
  return eventId && EVENT_ID_PATTERN.test(eventId) ? eventId : fallback;
}

export function metaPixelMethod(eventName: string): "track" | "trackCustom" {
  return STANDARD_META_EVENTS.has(eventName) ? "track" : "trackCustom";
}

export function trackingCookies(request: Request): { fbp?: string; fbc?: string; ttp?: string } {
  const cookies = parseCookies(request.headers.get("cookie") ?? "");
  const result: { fbp?: string; fbc?: string; ttp?: string } = {
    fbp: cookies._fbp,
    fbc: cookies._fbc ?? fbcFromFbclid(queryParamValue(request.url, "fbclid"))
  };
  if (cookies._ttp) result.ttp = cookies._ttp;
  return result;
}

export function generateFbp(): string {
  const random = randomDecimal();
  return `fb.1.${Date.now()}.${random}`;
}

export function generateVisitorId(): string {
  return `dg.${Date.now()}.${randomDecimal()}`;
}

export function fbcFromFbclid(fbclid: string | null): string | undefined {
  if (!fbclid) return undefined;
  return `fb.1.${Date.now()}.${fbclid}`;
}

export function resolveTrackingCookies(
  request: Request,
  generated: TrackingCookie[] = []
): ResolvedTrackingCookies {
  const existing = trackingCookies(request);
  const generatedMap = Object.fromEntries(generated.map((cookie) => [cookie.name, cookie.value]));
  const requestCookies = parseCookies(request.headers.get("cookie") ?? "");
  const resolved: ResolvedTrackingCookies = {
    fbp: existing.fbp ?? generatedMap._fbp,
    fbc: generatedMap._fbc ?? existing.fbc,
    externalId: requestCookies[VISITOR_COOKIE_NAME] ?? generatedMap[VISITOR_COOKIE_NAME],
    attribution: trackingAttribution(request, generated)
  };
  if (existing.ttp) resolved.ttp = existing.ttp;
  return resolved;
}

export function buildMetaCookieHeaders(request: Request): string[] {
  return formatTrackingCookieHeaders(request, getMetaCookiesToSet(request));
}

export function formatTrackingCookieHeaders(request: Request, cookies: TrackingCookie[]): string[] {
  return cookies.map(
    (cookie) => `${encodeURIComponent(cookie.name)}=${encodeURIComponent(cookie.value)}; Path=/; Max-Age=${cookie.maxAge ?? META_COOKIE_MAX_AGE}; SameSite=Lax${cookie.httpOnly ? "; HttpOnly" : ""}${new URL(request.url).protocol === "https:" ? "; Secure" : ""}`
  );
}

export interface MetaCookieOptions {
  refreshVisitorId?: boolean;
  consent?: ConsentState;
}

export function getMetaCookiesToSet(request: Request, options: MetaCookieOptions = {}): TrackingCookie[] {
  const consent = options.consent ?? resolveConsent(request);
  if (!consent.allowPersistentCookies) {
    return [];
  }

  const cookies = parseCookies(request.headers.get("cookie") ?? "");
  const result: TrackingCookie[] = [];
  const url = new URL(request.url);

  if (!cookies._fbp) result.push({ name: "_fbp", value: generateFbp() });
  if (!cookies[VISITOR_COOKIE_NAME]) {
    result.push({
      name: VISITOR_COOKIE_NAME,
      value: generateVisitorId(),
      maxAge: VISITOR_COOKIE_MAX_AGE,
      httpOnly: true
    });
  } else if (options.refreshVisitorId) {
    result.push({
      name: VISITOR_COOKIE_NAME,
      value: cookies[VISITOR_COOKIE_NAME],
      maxAge: VISITOR_COOKIE_MAX_AGE,
      httpOnly: true
    });
  }

  const fbclid = queryParamValue(url, "fbclid");
  if (fbclid && (!cookies._fbc || fbclidFromFbc(cookies._fbc) !== fbclid)) {
    const fbc = fbcFromFbclid(fbclid);
    if (fbc) result.push({ name: "_fbc", value: fbc });
  }

  const attribution = attributionFromRequest(request);
  const storedAttribution = decodeAttribution(cookies[ATTRIBUTION_COOKIE_NAME]);
  const sameOrigin = hasSameOriginReferrer(request);
  const externalRef = hasExternalReferrer(request);
  const hasStored = hasAttribution(storedAttribution);

  // Same-origin navigations (/out/..., /api/view, /api/subscribe) never overwrite stored
  // referrer or landingPath. A fresh external referrer without campaign params starts a
  // clean touch and replaces any stale stored campaign (while _fbc persists separately).
  const shouldUpdateAttribution = sameOrigin
    ? !hasStored && hasCampaignAttribution(attribution)
    : hasCampaignAttribution(attribution) || externalRef || (!cookies[ATTRIBUTION_COOKIE_NAME] && hasAttribution(attribution));

  if (shouldUpdateAttribution) {
    result.push({
      name: ATTRIBUTION_COOKIE_NAME,
      value: encodeAttribution(attribution),
      maxAge: ATTRIBUTION_COOKIE_MAX_AGE,
      httpOnly: true
    });
  }

  return result;
}

export interface PixelScriptOptions {
  pixelId: string | undefined;
  pageViewEventId: string;
  /** SHA-256 hex of the visitor id, mirrored server-side for dedup + advanced matching. */
  externalId?: string;
}

// The landing page fires PageView only. The meaningful conversion (ViewContent /
// Lead) is fired on the outbound streaming tap, so ViewContent means exactly one
// thing: "the visitor chose a platform to listen." See resolveClickEventName.
export function buildPixelScript(options: PixelScriptOptions): string {
  const { pixelId, pageViewEventId, externalId } = options;
  if (!pixelId) return "";
  // A 64-char hex string is recognised by fbevents.js as already hashed, so it is
  // passed through untouched and matches the SHA-256 external_id we send via CAPI.
  const initArgs = externalId
    ? `${JSON.stringify(pixelId)}, ${JSON.stringify({ external_id: externalId })}`
    : JSON.stringify(pixelId);
  return `
!function(f,b,e,v,n){if(f.fbq)return;n=f.fbq=function(){n.callMethod?
n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;
n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];
var load=function(){if(n._s)return;n._s=1;var t=b.createElement(e);t.async=!0;
t.src=v;var s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)};
var schedule=function(){if(f.requestIdleCallback){f.requestIdleCallback(load,{timeout:1500})}else{f.setTimeout(load,150)}};
if(b.readyState==='complete'){schedule()}else{f.addEventListener('load',schedule,{once:true})}
}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');
fbq('init', ${initArgs});
fbq('track', 'PageView', {}, {eventID: ${JSON.stringify(pageViewEventId)}});
`;
}

export function clientIpFromRequest(request: Request): string | undefined {
  const ipv6Header = request.headers.get("cf-connecting-ipv6")?.trim();
  if (ipv6Header) return ipv6Header;

  const connectingIp = request.headers.get("cf-connecting-ip")?.trim();
  return connectingIp || undefined;
}

interface CfGeoFields {
  country?: string | null;
  city?: string | null;
  region?: string | null;
  regionCode?: string | null;
  postalCode?: string | null;
}

function cfGeoFromRequest(request: Request): CfGeoFields {
  const cf = (request as Request & { cf?: CfGeoFields }).cf;
  const country = boundedGeo(cf?.country ?? request.headers.get("cf-ipcountry"));
  const city = boundedGeo(cf?.city ?? request.headers.get("cf-ipcity"));
  const regionCode = boundedGeo(cf?.regionCode ?? request.headers.get("cf-region-code") ?? cf?.region ?? request.headers.get("cf-region"));
  const postalCode = boundedGeo(cf?.postalCode ?? request.headers.get("cf-postal-code"));
  return {
    country: country || undefined,
    city: city || undefined,
    regionCode: regionCode || undefined,
    postalCode: postalCode || undefined
  };
}

function boundedGeo(value: string | null | undefined): string {
  return value?.trim().slice(0, 80) ?? "";
}

function normalizeCountryCode(value: string): string | undefined {
  const code = value.trim().toLowerCase();
  if (!code || code === "xx" || code === "t1") return undefined;
  return /^[a-z]{2}$/.test(code) ? code : undefined;
}

function normalizeCity(value: string): string | undefined {
  const normalized = value.trim().toLowerCase().replace(/[^a-z\u00C0-\u024F\u1E00-\u1EFF]/g, "");
  return normalized || undefined;
}

function normalizeState(value: string): string | undefined {
  const normalized = value.trim().toLowerCase().replace(/[^a-z]/g, "");
  return normalized || undefined;
}

function normalizeZip(value: string, country?: string): string | undefined {
  let normalized = value.trim().toLowerCase().replace(/[\s-]/g, "");
  if (!normalized) return undefined;
  if (country === "us" && /^\d{5}/.test(normalized)) normalized = normalized.slice(0, 5);
  return normalized;
}

export async function hashedGeoFromRequest(request: Request): Promise<{
  hashedCountry?: string;
  hashedCity?: string;
  hashedState?: string;
  hashedZip?: string;
}> {
  const geo = cfGeoFromRequest(request);
  const country = geo.country ? normalizeCountryCode(geo.country) : undefined;
  const city = geo.city ? normalizeCity(geo.city) : undefined;
  const state = geo.regionCode ? normalizeState(geo.regionCode) : undefined;
  const zip = geo.postalCode ? normalizeZip(geo.postalCode, country) : undefined;

  const [hashedCountry, hashedCity, hashedState, hashedZip] = await Promise.all([
    country ? sha256Hex(country) : undefined,
    city ? sha256Hex(city) : undefined,
    state ? sha256Hex(state) : undefined,
    zip ? sha256Hex(zip) : undefined
  ]);

  return { hashedCountry, hashedCity, hashedState, hashedZip };
}

export async function queueMetaEvent(env: RuntimeEnv, request: Request, link: SmartLink, options: {
  kind: EventKind;
  eventName: string;
  eventId: string;
  platform?: string;
  testEventCode?: string;
  cookies?: ResolvedTrackingCookies;
  email?: string;
  consent?: ConsentState;
  trafficQuality?: TrafficQuality;
  clientTz?: string;
  intentScore?: number;
  valueMultiplier?: number;
}): Promise<void> {
  if (isBot(request)) return;

  const consent = options.consent ?? resolveConsent(request);
  const trafficQuality = options.trafficQuality ?? classifyTrafficQuality(request, options.clientTz, consent);

  // Never pollute ad network optimization with datacenter/click-farm traffic or when user opted out.
  if (trafficQuality === "datacenter" || !consent.allowAdDispatch) {
    return;
  }

  const url = new URL(request.url);
  const cookies = options.cookies ?? resolveTrackingCookies(request);
  const linkType = effectiveLinkMode(link) === "presave" ? "pre_release" : "post_release";
  // Attach a value only to conversion events (the tap / pre-release action / email signup),
  // never to PageView — this is what unlocks value-based optimization.
  const baseValue = options.kind === "view" ? undefined : getMetaConversionValue(env);
  const resolvedMultiplier =
    options.valueMultiplier ??
    (options.intentScore !== undefined ? intentValueMultiplier(options.intentScore) : undefined);
  const conversionValue =
    baseValue === undefined
      ? undefined
      : resolvedMultiplier !== undefined
        ? Math.round(baseValue * resolvedMultiplier * 100) / 100
        : baseValue;

  const geo = await hashedGeoFromRequest(request);
  const rawReferer = request.headers.get("referer") ?? undefined;
  const externalReferrer = hasSameOriginReferrer(request)
    ? (cookies.attribution?.referrer && !isSameOriginUrl(cookies.attribution.referrer, url.origin)
      ? cookies.attribution.referrer
      : undefined)
    : rawReferer;
  const eventSourceUrl = resolveEventSourceUrl(url, link, options.kind, cookies.attribution);
  const payload: QueuedMetaEvent = {
    eventName: options.eventName,
    eventId: options.eventId,
    eventTime: Math.floor(Date.now() / 1000),
    actionSource: "website",
    eventSourceUrl,
    userAgent: request.headers.get("user-agent") ?? undefined,
    ip: clientIpFromRequest(request),
    referrer: externalReferrer,
    fbp: cookies.fbp,
    fbc: cookies.fbc,
    ttp: cookies.ttp ?? cookies.attribution?.ttp,
    externalId: cookies.externalId ? await sha256Hex(cookies.externalId) : undefined,
    hashedEmail: options.email ? await sha256Hex(options.email.trim().toLowerCase()) : undefined,
    hashedCountry: geo.hashedCountry,
    hashedCity: geo.hashedCity,
    hashedState: geo.hashedState,
    hashedZip: geo.hashedZip,
    attribution: cookies.attribution,
    linkId: link.id,
    slug: link.slug,
    isrc: link.track.isrc ?? undefined,
    trackTitle: link.track.title,
    artistName: link.track.artist_name,
    platform: options.platform,
    device: deviceHintsFromRequest(request),
    action: actionForKind(options.kind),
    linkType,
    cta: ctaForPlatform(options.platform, linkType),
    value: conversionValue,
    currency: conversionValue === undefined ? undefined : getMetaCurrency(env),
    ...(consent.metaLdu ? { metaLdu: true } : {}),
    ...(trafficQuality !== "clean" ? { trafficQuality } : {}),
    ...(options.intentScore !== undefined ? { intentScore: options.intentScore } : {}),
    ...(resolvedMultiplier !== undefined ? { valueMultiplier: resolvedMultiplier } : {})
  };

  if (!await claimMetaEvent(env, payload)) return;

  writeConversionAnalytics(env, request, payload, options.kind);

  const conversionQueue = (env as RuntimeEnv & { CONVERSION_EVENTS?: Queue<ConversionQueueMessage> }).CONVERSION_EVENTS;
  if (conversionQueue) {
    try {
      await conversionQueue.send({
        kind: options.kind,
        event: payload,
        queuedAt: Date.now(),
        testEventCode: options.testEventCode
      });
    } catch (error) {
      await releaseMetaEventClaim(env, payload);
      throw error;
    }
    return;
  }

  await Promise.allSettled([
    sendMetaBatch(env, [payload], { kind: options.kind, testEventCode: options.testEventCode }),
    dispatchTikTokEvent(env, payload, options.kind),
    dispatchGa4Event(env, payload, options.kind)
  ]);
}

export async function claimMetaEvent(env: RuntimeEnv, event: Pick<QueuedMetaEvent, "eventName" | "eventId">): Promise<boolean> {
  if (!env.DB) return true;
  const claimKey = `${event.eventName}:${event.eventId}`;
  const result = await env.DB.prepare("INSERT OR IGNORE INTO meta_event_claims (claim_key) VALUES (?)")
    .bind(claimKey)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

async function releaseMetaEventClaim(env: RuntimeEnv, event: Pick<QueuedMetaEvent, "eventName" | "eventId">): Promise<void> {
  if (!env.DB) return;
  await env.DB.prepare("DELETE FROM meta_event_claims WHERE claim_key = ?")
    .bind(`${event.eventName}:${event.eventId}`)
    .run();
}

export async function deleteExpiredMetaEventClaims(env: RuntimeEnv): Promise<number> {
  if (!env.DB) return 0;
  const result = await env.DB.prepare("DELETE FROM meta_event_claims WHERE created_at < datetime('now', '-90 days')").run();
  return result.meta?.changes ?? 0;
}

export async function processConversionQueueBatch(
  batch: MessageBatch<ConversionQueueMessage>,
  env: RuntimeEnv
): Promise<void> {
  for (const message of batch.messages) {
    try {
      const event = message.body.event;
      const queueKind = `${message.body.kind}:queue`;
      if (event.trafficQuality === "datacenter") {
        message.ack();
        continue;
      }

      const [result] = await Promise.all([
        sendMetaBatch(env, [event], {
          kind: queueKind,
          attempt: message.attempts,
          testEventCode: message.body.testEventCode
        }),
        dispatchTikTokEvent(env, event, queueKind).catch(() => undefined),
        dispatchGa4Event(env, event, queueKind).catch(() => undefined)
      ]);

      if (result.status === "sent" || result.retryable === false) {
        message.ack();
        continue;
      }

      message.retry({ delaySeconds: conversionRetryDelaySeconds(message.attempts) });
    } catch {
      message.retry({ delaySeconds: conversionRetryDelaySeconds(message.attempts) });
    }
  }
}

export async function processConversionDlqBatch(
  batch: MessageBatch<ConversionQueueMessage>,
  env: RuntimeEnv
): Promise<void> {
  for (const message of batch.messages) {
    const body = message.body;
    if (env.DB && body?.event) {
      try {
        await env.DB.prepare(
          `INSERT INTO capi_dlq (id, event_id, link_id, kind, attempts, payload)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
          .bind(
            newId("dlq"),
            body.event.eventId,
            body.event.linkId,
            String(body.kind ?? "unknown"),
            message.attempts,
            JSON.stringify(body)
          )
          .run();
      } catch (error) {
        console.error("Failed to archive DLQ event:", error);
      }
    }
    message.ack();
  }
}

function writeConversionAnalytics(env: RuntimeEnv, request: Request, event: QueuedMetaEvent, kind: EventKind): void {
  if (!env.ANALYTICS) return;

  const cf = (request as Request & {
    cf?: {
      country?: string;
      colo?: string;
      region?: string;
      city?: string;
      asOrganization?: string;
      asn?: number;
      botManagement?: {
        score?: number;
        verifiedBot?: boolean;
        verdict?: string;
      };
    };
  }).cf;

  env.ANALYTICS.writeDataPoint({
    blobs: [
      kind,
      event.eventName,
      event.linkId,
      event.slug,
      event.isrc ?? "",
      event.platform ?? "",
      event.attribution?.utmSource ?? "",
      event.attribution?.utmCampaign ?? "",
      event.attribution?.utmMedium ?? "",
      event.attribution?.adId ?? "",
      cf?.country ?? "",
      cf?.colo ?? "",
      cf?.region ?? "",
      cf?.city ?? "",
      cf?.asOrganization ?? "",
      request.headers.get("sec-ch-ua-platform") ?? "",
      request.headers.get("sec-ch-ua-mobile") ?? "",
      cf?.botManagement?.verdict ?? "",
      event.fbc ? "1" : "0",
      event.fbp ? "1" : "0"
    ].map(analyticsBlob),
    doubles: [
      Date.now(),
      event.eventTime,
      event.ip ? 1 : 0,
      event.userAgent ? 1 : 0,
      event.attribution?.fbclid ? 1 : 0,
      event.externalId ? 1 : 0,
      cf?.botManagement?.score ?? -1,
      cf?.asn ?? 0
    ],
    indexes: [event.linkId]
  });
}

function analyticsBlob(value: string): string {
  return value.slice(0, 256);
}

function conversionRetryDelaySeconds(attempts: number): number {
  return Math.min(Math.max(attempts, 1) * 30, 300);
}

export function buildMetaPayload(event: QueuedMetaEvent): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    event_name: event.eventName,
    event_time: event.eventTime,
    event_id: event.eventId,
    action_source: event.actionSource,
    event_source_url: event.eventSourceUrl,
    referrer_url: event.referrer,
    user_data: buildMetaUserData(event),
    custom_data: {
      action: event.action ?? defaultAction(event),
      value: event.value,
      currency: event.currency,
      intent_score: event.intentScore,
      servicename: event.platform,
      content_name: event.trackTitle,
      content_category: "music",
      content_ids: event.isrc ? [event.isrc] : [event.slug],
      content_type: "music",
      artist: event.artistName,
      artists: event.artistName.split(",").map((artist) => artist.trim()).filter(Boolean),
      song_name: event.trackTitle,
      slug: event.slug,
      platform: event.platform,
      link_type: event.linkType ?? "post_release",
      cta: event.cta,
      utm_source: event.attribution?.utmSource,
      utm_medium: event.attribution?.utmMedium,
      utm_campaign: event.attribution?.utmCampaign,
      utm_content: event.attribution?.utmContent,
      utm_term: event.attribution?.utmTerm,
      ad_id: event.attribution?.adId,
      adset_id: event.attribution?.adsetId,
      campaign_id: event.attribution?.campaignId,
      placement: event.attribution?.placement,
      landing_path: event.attribution?.landingPath,
      source_referrer: event.attribution?.referrer,
      browser_brands: event.device?.brands,
      browser_mobile: event.device?.mobile,
      browser_platform: event.device?.platform,
      browser_platform_version: event.device?.platformVersion,
      browser_full_version_list: event.device?.fullVersionList,
      device_model: event.device?.model,
      screen_resolution: event.device?.screenResolution,
      viewport_size: event.device?.viewportSize,
      device_pixel_ratio: event.device?.devicePixelRatio,
      timezone_offset: event.device?.timezoneOffset,
      browser_language: event.device?.browserLanguage,
      accept_language: event.device?.acceptLanguage
    }
  };

  if (event.metaLdu) {
    payload.data_processing_options = ["LDU"];
    payload.data_processing_options_country = 0;
    payload.data_processing_options_state = 0;
  }

  return payload;
}

export async function sendMetaBatch(
  env: RuntimeEnv,
  events: QueuedMetaEvent[],
  options: { kind?: string; attempt?: number; testEventCode?: string; skipRetryLog?: boolean } = {}
): Promise<SendMetaBatchResult> {
  const eligibleEvents = events.filter((event) => event.trafficQuality !== "datacenter");
  if (eligibleEvents.length === 0) {
    return { status: "sent", eventsReceived: 0 };
  }

  const [pixelId, accessToken, apiVersion] = await Promise.all([
    getMetaPixelId(env),
    getMetaAccessToken(env),
    getMetaApiVersion(env)
  ]);
  if (!accessToken || !pixelId) {
    const result: SendMetaBatchResult = {
      status: "failed",
      retryable: false,
      errorMessage: "Meta CAPI not configured"
    };
    if (!options.skipRetryLog && env.DB) {
      await logCapiResult(env, { event: eligibleEvents[0], kind: options.kind ?? "unknown", attempt: options.attempt }, result);
    }
    return result;
  }

  const url = `https://graph.facebook.com/${apiVersion}/${pixelId}/events`;
  const testEventCode = options.testEventCode;
  const body: Record<string, unknown> = {
    data: eligibleEvents.map((event) => buildMetaPayload(event)),
    access_token: accessToken
  };
  if (testEventCode) body.test_event_code = testEventCode;

  const kind = options.kind ?? "unknown";
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body)
    });
  } catch (error) {
    const result: SendMetaBatchResult = {
      status: "failed",
      retryable: true,
      errorMessage: error instanceof Error ? error.message : "Meta CAPI request failed"
    };
    if (!options.skipRetryLog) {
      await logCapiResult(env, { event: eligibleEvents[0], kind, attempt: options.attempt }, result);
    }
    return result;
  }

  const text = await response.text();
  let metaTraceId: string | undefined;
  let eventsReceived: number | undefined;
  let messages: unknown[] | undefined;
  try {
    const parsed = JSON.parse(text) as { fbtrace_id?: string; events_received?: number; messages?: unknown[] };
    metaTraceId = parsed.fbtrace_id;
    eventsReceived = parsed.events_received;
    messages = parsed.messages;
  } catch {
    // ignore parse errors
  }

  if (!response.ok) {
    const retryable = response.status === 429 || response.status >= 500;
    const result: SendMetaBatchResult = {
      status: "failed",
      retryable,
      httpStatus: response.status,
      metaTraceId,
      eventsReceived,
      messages,
      errorMessage: `Meta CAPI failed: ${response.status} ${text}`
    };
    if (!options.skipRetryLog) {
      await logCapiResult(env, { event: eligibleEvents[0], kind, attempt: options.attempt }, result);
    }
    return result;
  }

  if (eventsReceived !== eligibleEvents.length) {
    const result: SendMetaBatchResult = {
      status: "failed",
      retryable: true,
      httpStatus: response.status,
      metaTraceId,
      eventsReceived,
      messages,
      errorMessage: `Meta CAPI acceptance mismatch: expected ${eligibleEvents.length} events_received, got ${eventsReceived ?? "missing"}`
    };
    if (!options.skipRetryLog) {
      await logCapiResult(env, { event: eligibleEvents[0], kind, attempt: options.attempt }, result);
    }
    return result;
  }

  const result: SendMetaBatchResult = {
    status: "sent",
    httpStatus: response.status,
    metaTraceId,
    eventsReceived,
    messages
  };
  if (!options.skipRetryLog) {
    await logCapiResult(env, { event: eligibleEvents[0], kind, attempt: options.attempt }, result);
  }
  return result;
}

function buildMetaUserData(event: QueuedMetaEvent): Record<string, string> {
  const data: Record<string, string | undefined> = {
    client_user_agent: event.userAgent,
    client_ip_address: event.ip,
    fbp: event.fbp,
    fbc: event.fbc,
    external_id: event.externalId,
    em: event.hashedEmail,
    country: event.hashedCountry,
    ct: event.hashedCity,
    st: event.hashedState,
    zp: event.hashedZip
  };
  return Object.fromEntries(
    Object.entries(data).filter((entry): entry is [string, string] => entry[1] !== undefined)
  );
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function trackingAttribution(request: Request, generated: TrackingCookie[] = []): TrackingAttribution {
  const generatedMap = Object.fromEntries(generated.map((cookie) => [cookie.name, cookie.value]));
  const cookies = parseCookies(request.headers.get("cookie") ?? "");
  const stored = decodeAttribution(generatedMap[ATTRIBUTION_COOKIE_NAME] ?? cookies[ATTRIBUTION_COOKIE_NAME]);
  const incoming = attributionFromRequest(request);
  const sameOrigin = hasSameOriginReferrer(request);

  if (sameOrigin) {
    if (hasCampaignAttribution(stored)) return stored;
    if (hasAttribution(stored)) {
      if (hasCampaignAttribution(incoming)) {
        return {
          ...incoming,
          referrer: stored.referrer,
          landingPath: stored.landingPath
        };
      }
      return stored;
    }
    const { referrer: _ref, landingPath: _lp, ...campaignOnly } = incoming;
    return hasCampaignAttribution(campaignOnly) ? campaignOnly : {};
  }

  if (hasCampaignAttribution(incoming)) return incoming;
  if (hasExternalReferrer(request)) return incoming;
  return hasAttribution(stored) ? stored : incoming;
}

export function trackingQuerySuffix(url: URL, extra: Record<string, string | undefined> = {}): string {
  const params = new URLSearchParams();
  for (const key of TRACKING_QUERY_PARAMS) {
    const value = url.searchParams.get(key);
    if (value) params.set(key, value);
  }
  for (const [key, value] of Object.entries(extra)) {
    if (value) params.set(key, value);
  }
  const query = params.toString();
  return query ? `?${query}` : "";
}

export function hasPaidAttribution(attribution: TrackingAttribution | undefined): boolean {
  if (!attribution) return false;
  const paidMedium = attribution.utmMedium?.toLowerCase() ?? "";
  const paidSource = attribution.utmSource?.toLowerCase() ?? "";
  return Boolean(
    attribution.fbclid ||
    attribution.ttclid ||
    attribution.gclid ||
    attribution.wbraid ||
    attribution.gbraid ||
    attribution.sccid ||
    attribution.rdtCid ||
    attribution.adId ||
    attribution.adsetId ||
    attribution.campaignId ||
    paidSource === "meta" ||
    paidSource === "facebook" ||
    paidSource === "instagram" ||
    paidSource === "tiktok" ||
    paidSource === "google" ||
    paidSource === "snapchat" ||
    paidSource === "reddit" ||
    paidMedium.includes("paid") ||
    paidMedium.includes("cpc") ||
    paidMedium.includes("ppc")
  );
}

export function paidEventId(eventId: string): string {
  const suffix = "_paid";
  return eventId.endsWith(suffix) ? eventId : `${eventId}${suffix}`;
}

export function deviceHintsFromRequest(request: Request): DeviceHints | undefined {
  const url = new URL(request.url);
  const hints: DeviceHints = {
    brands: boundedHint(request.headers.get("sec-ch-ua"), 256),
    mobile: boundedHint(request.headers.get("sec-ch-ua-mobile"), 16),
    platform: boundedHint(request.headers.get("sec-ch-ua-platform"), 80),
    platformVersion: boundedHint(request.headers.get("sec-ch-ua-platform-version"), 80),
    model: boundedHint(request.headers.get("sec-ch-ua-model"), 120),
    fullVersionList: boundedHint(request.headers.get("sec-ch-ua-full-version-list"), 256),
    acceptLanguage: boundedHint(request.headers.get("accept-language"), 120),
    screenResolution: boundedHint(url.searchParams.get("sr"), 32),
    viewportSize: boundedHint(url.searchParams.get("vp"), 32),
    devicePixelRatio: boundedHint(url.searchParams.get("dpr"), 16),
    timezoneOffset: boundedHint(url.searchParams.get("tz"), 64),
    browserLanguage: boundedHint(url.searchParams.get("lang"), 80)
  };

  for (const key of Object.keys(hints) as Array<keyof DeviceHints>) {
    if (!hints[key]) delete hints[key];
  }

  return Object.keys(hints).length > 0 ? hints : undefined;
}

function boundedHint(value: string | null, maxLength: number): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, maxLength) : undefined;
}

function parseCookies(header: string): Record<string, string> {
  return Object.fromEntries(
    header
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const [key, ...value] = part.split("=");
        return [decodeCookiePart(key), decodeCookiePart(value.join("="))];
      })
  );
}

function decodeCookiePart(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function queryParamValue(url: string | URL, key: string): string | null {
  const rawQuery = typeof url === "string" ? new URL(url).search : url.search;
  const query = rawQuery.startsWith("?") ? rawQuery.slice(1) : rawQuery;
  for (const part of query.split("&")) {
    if (!part) continue;
    const [rawKey, ...rawValueParts] = part.split("=");
    if (decodeQueryPart(rawKey) === key) {
      return decodeQueryPart(rawValueParts.join("="));
    }
  }
  return null;
}

function decodeQueryPart(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function randomDecimal(): string {
  return crypto.getRandomValues(new Uint32Array(1))[0].toString();
}

function fbclidFromFbc(fbc: string): string {
  return fbc.slice(fbc.lastIndexOf(".") + 1);
}

function attributionFromRequest(request: Request): TrackingAttribution {
  const url = new URL(request.url);
  const cookies = parseCookies(request.headers.get("cookie") ?? "");
  const attribution: TrackingAttribution = {};
  for (const key of TRACKING_QUERY_PARAMS) {
    const value = key === "fbclid" ? queryParamValue(url, key) : url.searchParams.get(key);
    if (value) {
      attribution[ATTRIBUTION_KEYS[key]] = value;
    }
  }
  if (cookies._ttp) {
    attribution.ttp = cookies._ttp;
  }
  if (!attribution.utmSource) {
    if (attribution.ttclid) {
      attribution.utmSource = "tiktok";
      attribution.utmMedium ??= "paid";
    } else if (attribution.gclid || attribution.wbraid || attribution.gbraid) {
      attribution.utmSource = "google";
      attribution.utmMedium ??= "paid";
    } else if (attribution.sccid) {
      attribution.utmSource = "snapchat";
      attribution.utmMedium ??= "paid";
    } else if (attribution.rdtCid) {
      attribution.utmSource = "reddit";
      attribution.utmMedium ??= "paid";
    }
  }
  const referrer = request.headers.get("referer");
  if (referrer && !isSameOriginUrl(referrer, url.origin)) {
    attribution.referrer = referrer;
  }
  if (hasAttribution(attribution)) attribution.landingPath = url.pathname;
  return attribution;
}

function hasAttribution(attribution: TrackingAttribution): boolean {
  return Object.values(attribution).some(Boolean);
}

function hasCampaignAttribution(attribution: TrackingAttribution): boolean {
  return Boolean(
    attribution.utmSource ||
    attribution.utmMedium ||
    attribution.utmCampaign ||
    attribution.utmContent ||
    attribution.utmTerm ||
    attribution.adId ||
    attribution.adsetId ||
    attribution.campaignId ||
    attribution.placement ||
    attribution.fbclid ||
    attribution.ttclid ||
    attribution.gclid ||
    attribution.wbraid ||
    attribution.gbraid ||
    attribution.sccid ||
    attribution.rdtCid
  );
}

function isSameOriginUrl(rawUrl: string, origin: string): boolean {
  try {
    return new URL(rawUrl).origin === origin;
  } catch {
    return false;
  }
}

function resolveEventSourceUrl(
  requestUrl: URL,
  link: SmartLink,
  kind: EventKind,
  attribution?: TrackingAttribution
): string {
  // Outbound redirects (/out/...), view beacons (/api/view), and subscribe calls (/api/subscribe)
  // report the canonical fan landing page URL so browser Pixel and CAPI agree on event_source_url.
  if (kind === "view" || kind === "click" || kind === "presave" || kind === "subscribe") {
    const landing = new URL(`/${link.slug}`, requestUrl.origin);
    for (const key of TRACKING_QUERY_PARAMS) {
      const fromReq = key === "fbclid" ? queryParamValue(requestUrl, key) : requestUrl.searchParams.get(key);
      const fromAttr = attribution?.[ATTRIBUTION_KEYS[key]];
      const val = fromReq || fromAttr;
      if (val) landing.searchParams.set(key, val);
    }
    return landing.toString();
  }
  return requestUrl.toString();
}

function hasSameOriginReferrer(request: Request): boolean {
  const referrer = request.headers.get("referer");
  if (!referrer) return false;
  return isSameOriginUrl(referrer, new URL(request.url).origin);
}

function hasExternalReferrer(request: Request): boolean {
  const referrer = request.headers.get("referer");
  if (!referrer) return false;
  return !isSameOriginUrl(referrer, new URL(request.url).origin);
}

function encodeAttribution(attribution: TrackingAttribution): string {
  const json = JSON.stringify(attribution);
  const bytes = new TextEncoder().encode(json);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeAttribution(value: string | undefined): TrackingAttribution {
  if (!value) return {};
  try {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes)) as TrackingAttribution;
  } catch {
    return {};
  }
}

function actionForKind(kind: EventKind): string {
  if (kind === "view") return "pageview";
  if (kind === "click") return "musicservice";
  if (kind === "presave") return "pre_save";
  return "complete_registration";
}

function defaultAction(event: QueuedMetaEvent): string {
  return event.platform ? "musicservice" : "pageview";
}

function ctaForPlatform(platform: string | undefined, linkType: "pre_release" | "post_release"): string | undefined {
  if (!platform) return undefined;
  if (linkType === "pre_release") {
    if (platform === "spotify") return "Open on Spotify";
    if (platform === "apple") return "Open on Apple Music";
    return "Pre-release tap";
  }
  if (platform === "spotify") return "Play on Spotify";
  if (platform === "apple") return "Play on Apple Music";
  return "Listen";
}

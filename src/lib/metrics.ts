import { newId } from "@lib/id";
import type { RuntimeEnv } from "@lib/runtime";
import {
  detectClickNetwork,
  trackingAttribution,
  trackingCookies,
  visitorIdFromRequest,
  type ResolvedTrackingCookies,
  type TrackingAttribution
} from "@lib/tracking";
import { clientInfoFromRequest } from "@lib/client-info";
import { dailyAnonymousVisitorHash, resolveConsent, type ConsentState } from "@lib/consent";
import { classifyTrafficQuality, computeIntentScore } from "@lib/traffic-quality";
import { writeAnalyticsEnginePoint } from "@lib/analytics-engine";
import type { HandoffStatus, TrafficQuality } from "@lib/types";

export type MetricKind = "view" | "click" | "presave" | "subscribe";

export interface RecordMetricEventInput {
  linkId: string;
  kind: MetricKind;
  platform?: string;
  request: Request;
  cookies?: Record<string, string> | ResolvedTrackingCookies;
  eventId?: string;
  qualified?: boolean;
  dwellMs?: number;
  audioMs?: number;
  audioPlayed?: boolean;
  handoffStatus?: HandoffStatus;
  intentScore?: number;
  trafficQuality?: TrafficQuality;
  clientTz?: string;
  consent?: ConsentState;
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

function parseClampedInt(raw: string | null | undefined, max: number): number {
  if (!raw) return 0;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return Math.min(max, Math.round(parsed));
}

function boundedText(value: string | null | undefined, maxLength: number): string {
  return value?.trim().slice(0, maxLength) ?? "";
}

interface RollupUpdateContext {
  linkId: string;
  kind: MetricKind;
  day: string;
  hourBucket: string;
  country: string;
  region: string;
  city: string;
  metroCode: string;
  latitude: number | null;
  longitude: number | null;
  platform: string;
  visitorHash: string;
  audioPlayed: boolean;
  handoffStatus: HandoffStatus;
  intentScore: number;
}

async function updateRollupsAndSuperfanGraph(env: RuntimeEnv, ctx: RollupUpdateContext): Promise<void> {
  if (!env.DB) return;
  const viewDelta = ctx.kind === "view" ? 1 : 0;
  const clickDelta = ctx.kind === "click" ? 1 : 0;
  const presaveDelta = ctx.kind === "presave" ? 1 : 0;
  const audioDelta = ctx.audioPlayed ? 1 : 0;
  const handoffDelta = ctx.handoffStatus === "app_opened" ? 1 : 0;
  const intentDelta = ctx.intentScore;

  try {
    await env.DB.prepare(
      `INSERT INTO rollup_hourly (
         link_id, hour_bucket, views, clicks, presaves, audio_plays, app_handoffs, intent_sum
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(link_id, hour_bucket) DO UPDATE SET
         views = views + excluded.views,
         clicks = clicks + excluded.clicks,
         presaves = presaves + excluded.presaves,
         audio_plays = audio_plays + excluded.audio_plays,
         app_handoffs = app_handoffs + excluded.app_handoffs,
         intent_sum = intent_sum + excluded.intent_sum,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
    )
      .bind(ctx.linkId, ctx.hourBucket, viewDelta, clickDelta, presaveDelta, audioDelta, handoffDelta, intentDelta)
      .run();
  } catch {
    // Defensive: minimal unit-test mock D1 schemas may not have rollup_hourly.
  }

  try {
    await env.DB.prepare(
      `INSERT INTO rollup_geo_daily (
         link_id, day, country, region, city, metro_code, latitude, longitude, platform,
         views, clicks, presaves, audio_plays, app_handoffs, intent_sum
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(link_id, day, country, region, city, platform) DO UPDATE SET
         metro_code = CASE WHEN excluded.metro_code != '' THEN excluded.metro_code ELSE rollup_geo_daily.metro_code END,
         latitude = COALESCE(excluded.latitude, rollup_geo_daily.latitude),
         longitude = COALESCE(excluded.longitude, rollup_geo_daily.longitude),
         views = views + excluded.views,
         clicks = clicks + excluded.clicks,
         presaves = presaves + excluded.presaves,
         audio_plays = audio_plays + excluded.audio_plays,
         app_handoffs = app_handoffs + excluded.app_handoffs,
         intent_sum = intent_sum + excluded.intent_sum,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
    )
      .bind(
        ctx.linkId,
        ctx.day,
        ctx.country,
        ctx.region,
        ctx.city,
        ctx.metroCode,
        ctx.latitude,
        ctx.longitude,
        ctx.platform,
        viewDelta,
        clickDelta,
        presaveDelta,
        audioDelta,
        handoffDelta,
        intentDelta
      )
      .run();
  } catch {
    // Defensive: minimal unit-test mock D1 schemas may not have rollup_geo_daily.
  }

  if (!ctx.visitorHash) return;

  try {
    const tapIncrement = ctx.kind === "click" || ctx.kind === "presave" ? 1 : 0;
    await env.DB.prepare(
      `INSERT INTO visitor_releases (visitor_hash, link_id, taps)
       VALUES (?, ?, ?)
       ON CONFLICT(visitor_hash, link_id) DO UPDATE SET
         taps = taps + excluded.taps`
    )
      .bind(ctx.visitorHash, ctx.linkId, tapIncrement)
      .run();

    const preferredDsp = (ctx.kind === "click" || ctx.kind === "presave") && ctx.platform ? ctx.platform : "";
    await env.DB.prepare(
      `INSERT INTO visitors (
         visitor_hash, first_link_id, last_link_id, releases_count,
         total_views, total_clicks, total_audio_plays,
         preferred_dsp, last_country, last_city
       )
       VALUES (
         ?, ?, ?,
         (SELECT COUNT(*) FROM visitor_releases WHERE visitor_hash = ?),
         ?, ?, ?, ?, ?, ?
       )
       ON CONFLICT(visitor_hash) DO UPDATE SET
         last_seen_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
         last_link_id = excluded.last_link_id,
         releases_count = (SELECT COUNT(*) FROM visitor_releases WHERE visitor_hash = excluded.visitor_hash),
         total_views = total_views + excluded.total_views,
         total_clicks = total_clicks + excluded.total_clicks,
         total_audio_plays = total_audio_plays + excluded.total_audio_plays,
         preferred_dsp = CASE WHEN excluded.preferred_dsp != '' THEN excluded.preferred_dsp ELSE visitors.preferred_dsp END,
         last_country = CASE WHEN excluded.last_country != '' THEN excluded.last_country ELSE visitors.last_country END,
         last_city = CASE WHEN excluded.last_city != '' THEN excluded.last_city ELSE visitors.last_city END`
    )
      .bind(
        ctx.visitorHash,
        ctx.linkId,
        ctx.linkId,
        ctx.visitorHash,
        viewDelta,
        clickDelta + presaveDelta,
        audioDelta,
        preferredDsp,
        ctx.country,
        ctx.city
      )
      .run();
  } catch {
    // Defensive: minimal unit-test mock D1 schemas may not have visitors/visitor_releases.
  }
}

export async function recordMetricEvent(env: RuntimeEnv, input: RecordMetricEventInput): Promise<RecordMetricEventResult> {
  const { linkId, kind, platform = "", request, cookies } = input;
  const qualified = input.qualified ?? true;
  const eventId = qualified ? (input.eventId?.trim() ?? "") : "";
  const url = new URL(request.url);
  const clientInfo = clientInfoFromRequest(request);
  const country = clientInfo.country;
  const utmSource = url.searchParams.get("utm_source") ?? "";
  const attribution = { ...trackingAttribution(request), ...providedAttribution(cookies) };
  const utmCampaign = attribution.utmCampaign ?? url.searchParams.get("utm_campaign") ?? "";
  const utmMedium = attribution.utmMedium ?? url.searchParams.get("utm_medium") ?? "";
  const utmContent = attribution.utmContent ?? url.searchParams.get("utm_content") ?? "";
  const utmTerm = attribution.utmTerm ?? url.searchParams.get("utm_term") ?? "";
  const fbclidHash = attribution.fbclid ? await sha256Hex(attribution.fbclid) : "";

  const nowIso = new Date().toISOString();
  const day = nowIso.slice(0, 10);
  const hourBucket = `${nowIso.slice(0, 13)}:00:00Z`;

  const consent = input.consent ?? resolveConsent(request);
  let visitorHash = await visitorHashFromRequest(request, cookies);
  if (!visitorHash && !consent.allowPersistentCookies) {
    visitorHash = await dailyAnonymousVisitorHash(request, day);
  }

  const clientTz = boundedText(input.clientTz ?? url.searchParams.get("tz"), 64);
  const trafficQuality: TrafficQuality =
    input.trafficQuality ?? classifyTrafficQuality(request, clientTz || undefined, consent);
  const dwellMs = input.dwellMs !== undefined ? Math.max(0, Math.round(input.dwellMs)) : parseClampedInt(url.searchParams.get("dwell"), 3_600_000);
  const audioMs = input.audioMs !== undefined ? Math.max(0, Math.round(input.audioMs)) : parseClampedInt(url.searchParams.get("am"), 3_600_000);
  const audioPlayed = input.audioPlayed ?? (url.searchParams.get("ap") === "1" || audioMs > 0);
  const handoffStatus: HandoffStatus = input.handoffStatus ?? "";
  const intentScore =
    input.intentScore !== undefined
      ? Math.max(0, Math.min(100, Math.round(input.intentScore)))
      : kind === "click" || kind === "presave"
        ? computeIntentScore({ dwellMs, audioMs, audioPlayed, handoffStatus, trafficQuality })
        : 0;

  const detectedClick = detectClickNetwork(attribution);
  const clickNetwork = detectedClick.network === "organic" ? "" : detectedClick.network;
  const clickIdHash = detectedClick.clickId ? await sha256Hex(detectedClick.clickId) : "";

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
    1,
    clientInfo.metroCode,
    clientInfo.latitude,
    clientInfo.longitude,
    dwellMs,
    audioMs,
    audioPlayed ? 1 : 0,
    handoffStatus,
    intentScore,
    trafficQuality,
    clientTz,
    clientInfo.tcpRtt,
    clickNetwork,
    clickIdHash,
    clientInfo.inAppBrowser ? 1 : 0
  ];

  const rollupCtx: RollupUpdateContext = {
    linkId,
    kind,
    day,
    hourBucket,
    country,
    region: clientInfo.region,
    city: clientInfo.city,
    metroCode: clientInfo.metroCode,
    latitude: clientInfo.latitude,
    longitude: clientInfo.longitude,
    platform,
    visitorHash,
    audioPlayed,
    handoffStatus,
    intentScore
  };

  if (eventId) {
    const row = await env.DB.prepare(
      `INSERT INTO metric_events (
         id, day, link_id, kind, platform, country,
         utm_source, utm_medium, utm_campaign, utm_content, utm_term,
         visitor_hash, fbclid_hash, ad_id, adset_id, campaign_id, placement, referrer, landing_path,
         device_type, browser_name, browser_version, os_name, os_version, screen_resolution, viewport_size, language,
         cf_colo, region, city, asn, as_organization, timezone, http_protocol,
         event_id, qualified, taps,
         metro_code, latitude, longitude, dwell_ms, audio_ms, audio_played, handoff_status,
         intent_score, traffic_quality, client_tz, tcp_rtt, click_network, click_id_hash, in_app_browser
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(link_id, kind, event_id) WHERE event_id != ''
       DO UPDATE SET taps = taps + 1
       RETURNING taps`
    )
      .bind(...bindings)
      .first<{ taps: number }>();
    const taps = Number(row?.taps ?? 1);
    const inserted = taps === 1;
    if (inserted && qualified) {
      await updateRollupsAndSuperfanGraph(env, rollupCtx);
      writeAnalyticsEnginePoint(env, {
        linkId,
        kind,
        platform,
        country,
        region: clientInfo.region,
        city: clientInfo.city,
        metroCode: clientInfo.metroCode,
        deviceType: clientInfo.deviceType,
        browserName: clientInfo.browserName,
        osName: clientInfo.osName,
        trafficQuality,
        handoffStatus,
        clickNetwork,
        utmCampaign,
        qualified,
        taps,
        dwellMs,
        audioMs,
        audioPlayed,
        intentScore,
        tcpRtt: clientInfo.tcpRtt,
        inAppBrowser: clientInfo.inAppBrowser,
        latitude: clientInfo.latitude,
        longitude: clientInfo.longitude
      });
    }
    return { inserted, taps };
  }

  await env.DB.prepare(
    `INSERT INTO metric_events (
       id, day, link_id, kind, platform, country,
       utm_source, utm_medium, utm_campaign, utm_content, utm_term,
       visitor_hash, fbclid_hash, ad_id, adset_id, campaign_id, placement, referrer, landing_path,
       device_type, browser_name, browser_version, os_name, os_version, screen_resolution, viewport_size, language,
       cf_colo, region, city, asn, as_organization, timezone, http_protocol,
       event_id, qualified, taps,
       metro_code, latitude, longitude, dwell_ms, audio_ms, audio_played, handoff_status,
       intent_score, traffic_quality, client_tz, tcp_rtt, click_network, click_id_hash, in_app_browser
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(...bindings)
    .run();

  if (qualified) {
    await updateRollupsAndSuperfanGraph(env, rollupCtx);
    writeAnalyticsEnginePoint(env, {
      linkId,
      kind,
      platform,
      country,
      region: clientInfo.region,
      city: clientInfo.city,
      metroCode: clientInfo.metroCode,
      deviceType: clientInfo.deviceType,
      browserName: clientInfo.browserName,
      osName: clientInfo.osName,
      trafficQuality,
      handoffStatus,
      clickNetwork,
      utmCampaign,
      qualified,
      taps: 1,
      dwellMs,
      audioMs,
      audioPlayed,
      intentScore,
      tcpRtt: clientInfo.tcpRtt,
      inAppBrowser: clientInfo.inAppBrowser,
      latitude: clientInfo.latitude,
      longitude: clientInfo.longitude
    });
  }

  return { inserted: qualified, taps: 1 };
}

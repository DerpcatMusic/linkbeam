import type { APIRoute } from "astro";
import { getPublishedLink } from "@lib/db";
import { defer, getRuntimeEnv } from "@lib/runtime";
import { isBot, isPrefetchRequest } from "@lib/bots";
import { clientInfoFromRequest } from "@lib/client-info";
import { resolveConsent } from "@lib/consent";
import { queueMetaEvent, resolveTrackingCookies } from "@lib/tracking";
import { classifyTrafficQuality, computeIntentScore, intentValueMultiplier } from "@lib/traffic-quality";
import type { HandoffStatus } from "@lib/types";

const EVENT_ID_PATTERN = /^[A-Za-z0-9_.:-]{8,160}$/;
const VALID_KINDS = new Set([
  "audio_play",
  "audio_3s",
  "audio_10s",
  "audio_complete",
  "dwell",
  "handoff"
] as const);
const VALID_HANDOFF = new Set<HandoffStatus>(["", "app_opened", "web_fallback", "bounced", "web_direct"]);

type EngageKind = "audio_play" | "audio_3s" | "audio_10s" | "audio_complete" | "dwell" | "handoff";

interface EngagePayload {
  slug?: unknown;
  eid?: unknown;
  kind?: unknown;
  dwellMs?: unknown;
  audioMs?: unknown;
  handoffStatus?: unknown;
  clientTz?: unknown;
  platform?: unknown;
}

interface ExistingMetricRow {
  day: string;
  country: string;
  region: string;
  city: string;
  metro_code: string;
  latitude: number | null;
  longitude: number | null;
  platform: string;
  visitor_hash: string;
  dwell_ms: number;
  audio_ms: number;
  audio_played: number;
  handoff_status: string;
  intent_score: number;
  client_tz: string;
  created_at: string;
}

function isAllowedOrigin(request: Request): boolean {
  const expectedOrigin = new URL(request.url).origin;
  const origin = request.headers.get("origin");
  if (origin) return origin === expectedOrigin;
  const referer = request.headers.get("referer");
  if (!referer) return false;
  try {
    return new URL(referer).origin === expectedOrigin;
  } catch {
    return false;
  }
}

function clampMs(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(3_600_000, Math.round(n));
}

function isAudioKind(kind: EngageKind): boolean {
  return kind === "audio_play" || kind === "audio_3s" || kind === "audio_10s" || kind === "audio_complete";
}

function minAudioMsForKind(kind: EngageKind): number {
  if (kind === "audio_3s") return 3_000;
  if (kind === "audio_10s") return 10_000;
  if (kind === "audio_complete") return 28_000;
  return 0;
}

/**
 * First-party engagement beacon (`POST /api/engage`).
 * Enriches an existing view/click metric_events row with dwell time, 30s preview
 * audio milestones, and native app handoff confirmation, then updates rollups
 * and optionally queues a value-boosted high-intent signal.
 */
export const POST: APIRoute = async (context) => {
  const { request } = context;
  if (!isAllowedOrigin(request)) {
    return new Response(null, { status: 403 });
  }
  if (isBot(request) || isPrefetchRequest(request)) {
    return new Response(null, { status: 204 });
  }

  let body: EngagePayload;
  try {
    const raw = await request.text();
    if (!raw || raw.length > 4096) return new Response(null, { status: 400 });
    body = JSON.parse(raw) as EngagePayload;
  } catch {
    return new Response(null, { status: 400 });
  }

  const slug = typeof body.slug === "string" ? body.slug.trim() : "";
  const eid = typeof body.eid === "string" ? body.eid.trim() : "";
  const kind = typeof body.kind === "string" ? (body.kind.trim() as EngageKind) : ("" as EngageKind);

  if (!slug || !EVENT_ID_PATTERN.test(eid) || !VALID_KINDS.has(kind)) {
    return new Response(null, { status: 400 });
  }

  const rawHandoff = typeof body.handoffStatus === "string" ? (body.handoffStatus.trim() as HandoffStatus) : "";
  if (!VALID_HANDOFF.has(rawHandoff)) {
    return new Response(null, { status: 400 });
  }

  const env = getRuntimeEnv(context);
  const link = await getPublishedLink(env, slug);
  if (!link) return new Response(null, { status: 404 });

  const dwellMs = clampMs(body.dwellMs);
  const audioMs = Math.max(clampMs(body.audioMs), minAudioMsForKind(kind));
  const audioPlayed = isAudioKind(kind) || audioMs > 0;
  const handoffStatus: HandoffStatus = rawHandoff;
  const clientTz = typeof body.clientTz === "string" ? body.clientTz.trim().slice(0, 64) : "";
  const platform = typeof body.platform === "string" ? body.platform.trim().slice(0, 32) : "";

  const consent = resolveConsent(request);
  const trafficQuality = classifyTrafficQuality(request, clientTz || undefined, consent);
  const clientInfo = clientInfoFromRequest(request);
  const trackingCookies = resolveTrackingCookies(request);

  const processEngagement = async () => {
    const existing = await env.DB.prepare(
      `SELECT day, country, region, city, metro_code, latitude, longitude, platform,
              visitor_hash, dwell_ms, audio_ms, audio_played, handoff_status, intent_score,
              client_tz, created_at
       FROM metric_events
       WHERE link_id = ? AND event_id = ?
       LIMIT 1`
    )
      .bind(link.id, eid)
      .first<ExistingMetricRow>();

    const mergedDwellMs = Math.max(existing?.dwell_ms ?? 0, dwellMs);
    const mergedAudioMs = Math.max(existing?.audio_ms ?? 0, audioMs);
    const mergedAudioPlayed = Boolean((existing?.audio_played ?? 0) > 0 || audioPlayed);
    const mergedHandoff: HandoffStatus =
      handoffStatus || ((existing?.handoff_status ?? "") as HandoffStatus);
    const mergedClientTz = clientTz || existing?.client_tz || "";

    let isRepeat = false;
    const visitorHash = existing?.visitor_hash ?? "";
    if (visitorHash) {
      try {
        const visitor = await env.DB.prepare("SELECT releases_count FROM visitors WHERE visitor_hash = ?")
          .bind(visitorHash)
          .first<{ releases_count: number }>();
        isRepeat = (visitor?.releases_count ?? 1) > 1;
      } catch {
        // Ignore if visitors table unavailable in mock DB.
      }
    }

    const nextIntentScore = computeIntentScore({
      dwellMs: mergedDwellMs,
      audioMs: mergedAudioMs,
      audioPlayed: mergedAudioPlayed,
      handoffStatus: mergedHandoff,
      isRepeat,
      trafficQuality
    });

    if (existing) {
      await env.DB.prepare(
        `UPDATE metric_events
         SET dwell_ms = MAX(dwell_ms, ?),
             audio_ms = MAX(audio_ms, ?),
             audio_played = MAX(audio_played, ?),
             handoff_status = CASE WHEN ? != '' THEN ? ELSE handoff_status END,
             intent_score = MAX(intent_score, ?),
             client_tz = CASE WHEN ? != '' THEN ? ELSE client_tz END,
             traffic_quality = CASE WHEN ? != 'clean' THEN ? ELSE traffic_quality END
         WHERE link_id = ? AND event_id = ?`
      )
        .bind(
          mergedDwellMs,
          mergedAudioMs,
          mergedAudioPlayed ? 1 : 0,
          handoffStatus,
          handoffStatus,
          nextIntentScore,
          mergedClientTz,
          mergedClientTz,
          trafficQuality,
          trafficQuality,
          link.id,
          eid
        )
        .run();
    }

    const audioPlayDelta = (!existing || existing.audio_played === 0) && mergedAudioPlayed ? 1 : 0;
    const handoffDelta =
      (!existing || existing.handoff_status !== "app_opened") && mergedHandoff === "app_opened" ? 1 : 0;
    const intentDelta = Math.max(0, nextIntentScore - (existing?.intent_score ?? 0));

    const nowIso = new Date().toISOString();
    const day = existing?.day || nowIso.slice(0, 10);
    const hourBucket = `${(existing?.created_at || nowIso).slice(0, 13)}:00:00Z`;
    const country = existing?.country ?? clientInfo.country;
    const region = existing?.region ?? clientInfo.region;
    const city = existing?.city ?? clientInfo.city;
    const metroCode = existing?.metro_code ?? clientInfo.metroCode;
    const latitude = existing?.latitude ?? clientInfo.latitude;
    const longitude = existing?.longitude ?? clientInfo.longitude;
    const effectivePlatform = existing?.platform || platform;

    if (audioPlayDelta > 0 || handoffDelta > 0 || intentDelta > 0) {
      try {
        await env.DB.prepare(
          `INSERT INTO rollup_hourly (
             link_id, hour_bucket, audio_plays, app_handoffs, intent_sum
           )
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(link_id, hour_bucket) DO UPDATE SET
             audio_plays = audio_plays + excluded.audio_plays,
             app_handoffs = app_handoffs + excluded.app_handoffs,
             intent_sum = intent_sum + excluded.intent_sum,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
        )
          .bind(link.id, hourBucket, audioPlayDelta, handoffDelta, intentDelta)
          .run();
      } catch {
        // Defensive for minimal mock D1 schemas.
      }

      try {
        await env.DB.prepare(
          `INSERT INTO rollup_geo_daily (
             link_id, day, country, region, city, metro_code, latitude, longitude, platform,
             audio_plays, app_handoffs, intent_sum
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(link_id, day, country, region, city, platform) DO UPDATE SET
             audio_plays = audio_plays + excluded.audio_plays,
             app_handoffs = app_handoffs + excluded.app_handoffs,
             intent_sum = intent_sum + excluded.intent_sum,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
        )
          .bind(
            link.id,
            day,
            country,
            region,
            city,
            metroCode,
            latitude,
            longitude,
            effectivePlatform,
            audioPlayDelta,
            handoffDelta,
            intentDelta
          )
          .run();
      } catch {
        // Defensive for minimal mock D1 schemas.
      }
    }

    if (audioPlayDelta > 0 && visitorHash) {
      try {
        await env.DB.prepare(
          `UPDATE visitors
           SET total_audio_plays = total_audio_plays + 1,
               last_seen_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
           WHERE visitor_hash = ?`
        )
          .bind(visitorHash)
          .run();
      } catch {
        // Defensive for minimal mock D1 schemas.
      }
    }

    // High-intent engagement signals can fire a value-boosted optimization event.
    const isHighIntentSignal = kind === "audio_10s" || handoffStatus === "app_opened";
    if (isHighIntentSignal && trafficQuality !== "datacenter" && consent.allowAdDispatch) {
      const signalSuffix = kind === "audio_10s" ? "audio10s" : "handoff";
      const eventName = kind === "audio_10s" ? "Audio_Preview_10s" : "App_Handoff_Confirmed";
      await queueMetaEvent(env, request, link, {
        kind: "click",
        eventName,
        eventId: `${eid}_${signalSuffix}`,
        platform: effectivePlatform || undefined,
        cookies: trackingCookies,
        consent,
        trafficQuality,
        clientTz: mergedClientTz || undefined,
        intentScore: nextIntentScore,
        valueMultiplier: intentValueMultiplier(nextIntentScore)
      });
    }
  };

  defer(context, processEngagement());
  return new Response(null, { status: 204 });
};

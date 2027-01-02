import type { APIRoute } from "astro";
import { getPublishedLink, incrementDailyMetric } from "@lib/db";
import { notFound } from "@lib/http";
import { defer, getRuntimeEnv } from "@lib/runtime";
import { isPrefetchRequest, isQualifiedTap } from "@lib/bots";
import { resolveConsent } from "@lib/consent";
import { applyGeoRouting } from "@lib/deep-links";
import { resolveOutboundMetaEvents } from "@lib/effective-mode";
import {
  createEventId,
  eventIdFromRequest,
  formatTrackingCookieHeaders,
  getMetaCookiesToSet,
  preferredPlatformCookie,
  queueMetaEvent,
  resolveTrackingCookies
} from "@lib/tracking";
import { recordMetricEvent } from "@lib/metrics";
import { spotifyDestinationUrl } from "@lib/spotify-links";
import { classifyTrafficQuality, computeIntentScore, intentValueMultiplier } from "@lib/traffic-quality";

function parseClampedParam(raw: string | null, max: number): number {
  if (!raw) return 0;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(max, Math.round(n));
}

export const handleOutbound: APIRoute = async (context) => {
  const env = getRuntimeEnv(context);
  const slug = context.params.slug ?? "";
  const platform = context.params.platform ?? "";
  const link = await getPublishedLink(env, slug);
  if (!link) return notFound();

  const cfCountry =
    (context.request as Request & { cf?: { country?: string } }).cf?.country ??
    context.request.headers.get("cf-ipcountry") ??
    "";
  const geoRouted = applyGeoRouting(link, cfCountry);
  const destination = geoRouted.destinations.find((item) => item.platform === platform);
  if (!destination) return notFound();

  const targetUrl = spotifyDestinationUrl(link, destination);
  const url = new URL(context.request.url);
  const trackOnly = url.searchParams.get("track_only") === "1";
  const isDemo = url.searchParams.get("demo") === "1";

  // Homepage / demo clicks always redirect cleanly with zero metrics or Meta writes.
  if (isDemo || isPrefetchRequest(context.request)) {
    return trackOnly ? new Response(null, { status: 204 }) : context.redirect(targetUrl, 302);
  }

  const isPresave = link.mode === "presave";
  const kind = isPresave ? "presave" : "click";

  const consent = resolveConsent(context.request);
  const clientTz = url.searchParams.get("tz")?.trim().slice(0, 64) || undefined;
  const dwellMs = parseClampedParam(url.searchParams.get("dwell"), 3_600_000);
  const audioMs = parseClampedParam(url.searchParams.get("am"), 3_600_000);
  const audioPlayed = url.searchParams.get("ap") === "1" || audioMs > 0;
  const trafficQuality = classifyTrafficQuality(context.request, clientTz, consent);

  if (!isQualifiedTap(context.request)) {
    // Always redirect the visitor, but record as an unqualified diagnostic hit with
    // no event_id, no daily_metrics increment, and zero Meta CAPI sends.
    defer(
      context,
      recordMetricEvent(env, {
        linkId: link.id,
        kind,
        platform,
        request: context.request,
        qualified: false,
        dwellMs,
        audioMs,
        audioPlayed,
        trafficQuality,
        clientTz,
        consent
      })
    );
    return trackOnly ? new Response(null, { status: 204 }) : context.redirect(targetUrl, 302);
  }

  const cookiesToSet = consent.allowPersistentCookies
    ? [...getMetaCookiesToSet(context.request, { consent }), preferredPlatformCookie(destination.platform)]
    : [];
  const trackingCookies = resolveTrackingCookies(context.request, cookiesToSet);
  const eventId = eventIdFromRequest(context.request, createEventId(kind, link, platform));
  const handoffStatus = trackOnly ? "" : "web_direct";
  const intentScore = computeIntentScore({
    dwellMs,
    audioMs,
    audioPlayed,
    handoffStatus,
    trafficQuality
  });
  const hasEngagementSignal = dwellMs > 0 || audioPlayed || trafficQuality === "tz_mismatch";
  const valueMultiplier = hasEngagementSignal ? intentValueMultiplier(intentScore) : undefined;

  // Single deduped click ledger: increment daily_metrics and send Meta CAPI ONLY on
  // the first tap (taps === 1) for a given (link_id, kind, event_id). Repeat rage-taps
  // increment `taps` as a diagnostic without inflating counts or Meta conversions.
  const recordAndDispatch = async () => {
    const ledger = await recordMetricEvent(env, {
      linkId: link.id,
      kind,
      platform,
      request: context.request,
      cookies: trackingCookies,
      eventId,
      qualified: true,
      dwellMs,
      audioMs,
      audioPlayed,
      handoffStatus,
      intentScore,
      trafficQuality,
      clientTz,
      consent
    });
    if (!ledger.inserted) return;

    await Promise.all([
      incrementDailyMetric(env, link.id, isPresave ? "presaves" : "clicks", platform),
      ...resolveOutboundMetaEvents(link, eventId).map((metaEvent) =>
        queueMetaEvent(env, context.request, link, {
          kind,
          eventName: metaEvent.eventName,
          eventId: metaEvent.eventId,
          platform,
          cookies: trackingCookies,
          consent,
          trafficQuality,
          clientTz,
          intentScore,
          valueMultiplier
        })
      )
    ]);
  };

  defer(context, recordAndDispatch());

  const response = trackOnly ? new Response(null, { status: 204 }) : context.redirect(targetUrl, 302);
  for (const cookie of formatTrackingCookieHeaders(context.request, cookiesToSet)) response.headers.append("Set-Cookie", cookie);
  return response;
};

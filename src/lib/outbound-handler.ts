import type { APIRoute } from "astro";
import { getPublishedLink, incrementDailyMetric } from "@lib/db";
import { notFound } from "@lib/http";
import { defer, getRuntimeEnv } from "@lib/runtime";
import { isPrefetchRequest, isQualifiedTap } from "@lib/bots";
import { resolveOutboundMetaEvents } from "@lib/effective-mode";
import { createEventId, eventIdFromRequest, formatTrackingCookieHeaders, getMetaCookiesToSet, preferredPlatformCookie, queueMetaEvent, resolveTrackingCookies } from "@lib/tracking";
import { recordMetricEvent } from "@lib/metrics";
import { spotifyDestinationUrl } from "@lib/spotify-links";

export const handleOutbound: APIRoute = async (context) => {
  const env = getRuntimeEnv(context);
  const slug = context.params.slug ?? "";
  const platform = context.params.platform ?? "";
  const link = await getPublishedLink(env, slug);
  if (!link) return notFound();
  const destination = link.destinations.find((item) => item.platform === platform);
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
        qualified: false
      })
    );
    return trackOnly ? new Response(null, { status: 204 }) : context.redirect(targetUrl, 302);
  }

  const cookiesToSet = [...getMetaCookiesToSet(context.request), preferredPlatformCookie(destination.platform)];
  const trackingCookies = resolveTrackingCookies(context.request, cookiesToSet);
  const eventId = eventIdFromRequest(context.request, createEventId(kind, link, platform));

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
      qualified: true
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
          cookies: trackingCookies
        })
      )
    ]);
  };

  defer(context, recordAndDispatch());

  const response = trackOnly ? new Response(null, { status: 204 }) : context.redirect(targetUrl, 302);
  for (const cookie of formatTrackingCookieHeaders(context.request, cookiesToSet)) response.headers.append("Set-Cookie", cookie);
  return response;
};

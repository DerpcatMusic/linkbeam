import type { APIRoute } from "astro";
import { getPublishedLink, incrementDailyMetric } from "@lib/db";
import { defer, getRuntimeEnv } from "@lib/runtime";
import { isBot, isPrefetchRequest } from "@lib/bots";
import { resolveConsent } from "@lib/consent";
import { getMetaCookiesToSet, queueMetaEvent, resolveTrackingCookies } from "@lib/tracking";
import { recordMetricEvent } from "@lib/metrics";
import { classifyTrafficQuality } from "@lib/traffic-quality";

const SCREEN_DIM_PATTERN = /^\d{2,5}x\d{2,5}$/;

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

function parseClampedParam(raw: string | null, max: number): number {
  if (!raw) return 0;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(max, Math.round(n));
}

/**
 * JS-verified PageView beacon (`POST /api/view?slug=...&eid=...&sr=...`).
 * Mirrors the same JS-execution standard as qualified outbound taps so non-JS bots
 * cannot depress tap rate or pollute Meta PageView CAPI events.
 */
export const POST: APIRoute = async (context) => {
  const { request } = context;
  if (!isAllowedOrigin(request)) {
    return new Response(null, { status: 403 });
  }
  if (isBot(request) || isPrefetchRequest(request)) {
    return new Response(null, { status: 204 });
  }

  const url = new URL(request.url);
  const slug = url.searchParams.get("slug")?.trim() ?? "";
  const eventId = url.searchParams.get("eid")?.trim() ?? "";
  const screenResolution = url.searchParams.get("sr")?.trim() ?? "";

  if (!slug || !eventId || !SCREEN_DIM_PATTERN.test(screenResolution)) {
    return new Response(null, { status: 400 });
  }

  const env = getRuntimeEnv(context);
  const link = await getPublishedLink(env, slug);
  if (!link) return new Response(null, { status: 404 });

  const expectedPrefix = `view_${link.id}_`;
  if (!eventId.startsWith(expectedPrefix) || !/^[A-Za-z0-9_.:-]{8,160}$/.test(eventId)) {
    return new Response(null, { status: 400 });
  }

  const consent = resolveConsent(request);
  const clientTz = url.searchParams.get("tz")?.trim().slice(0, 64) || undefined;
  const dwellMs = parseClampedParam(url.searchParams.get("dwell"), 3_600_000);
  const audioMs = parseClampedParam(url.searchParams.get("am"), 3_600_000);
  const audioPlayed = url.searchParams.get("ap") === "1" || audioMs > 0;
  const trafficQuality = classifyTrafficQuality(request, clientTz, consent);

  const cookiesToSet = getMetaCookiesToSet(request, { consent });
  const trackingCookies = resolveTrackingCookies(request, cookiesToSet);

  const recordAndDispatch = async () => {
    const ledger = await recordMetricEvent(env, {
      linkId: link.id,
      kind: "view",
      request,
      cookies: trackingCookies,
      eventId,
      qualified: true,
      dwellMs,
      audioMs,
      audioPlayed,
      trafficQuality,
      clientTz,
      consent
    });
    if (!ledger.inserted) return;

    await Promise.all([
      incrementDailyMetric(env, link.id, "views"),
      queueMetaEvent(env, request, link, {
        kind: "view",
        eventName: "PageView",
        eventId,
        cookies: trackingCookies,
        consent,
        trafficQuality,
        clientTz
      })
    ]);
  };

  defer(context, recordAndDispatch());
  return new Response(null, { status: 204 });
};

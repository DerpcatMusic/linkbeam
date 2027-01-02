import { newId } from "@lib/id";
import type { RuntimeEnv } from "@lib/runtime";
import type { QueuedMetaEvent } from "@lib/tracking";

export type AdNetworkDispatchStatus = "sent" | "failed" | "skipped";

export interface AdNetworkDispatchResult {
  network: "tiktok" | "google";
  status: AdNetworkDispatchStatus;
  httpStatus?: number;
  errorMessage?: string;
}

async function resolveSettingOrEnv(
  env: RuntimeEnv,
  envValue: string | undefined,
  settingKey: string
): Promise<string | undefined> {
  const fromEnv = envValue?.trim();
  if (fromEnv) return fromEnv;
  if (!env.DB) return undefined;
  try {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?")
      .bind(settingKey)
      .first<{ value: string }>();
    return row?.value?.trim() || undefined;
  } catch {
    return undefined;
  }
}

async function logAdNetworkDelivery(
  env: RuntimeEnv,
  network: "tiktok" | "google",
  event: QueuedMetaEvent,
  kind: string,
  result: AdNetworkDispatchResult
): Promise<void> {
  if (!env.DB || result.status === "skipped") return;
  try {
    await env.DB.prepare(
      `INSERT INTO capi_log (
         id, event_id, link_id, kind, status, http_status,
         meta_trace_id, error_message, attempt, payload, network
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        newId("cap"),
        event.eventId,
        event.linkId,
        kind,
        result.status,
        result.httpStatus ?? null,
        null,
        result.errorMessage ?? null,
        1,
        JSON.stringify(event),
        network
      )
      .run();
  } catch {
    // Minimal mock D1 tables in unit tests may not include capi_log or network column.
  }
}

function mapTikTokEventName(metaEventName: string): string {
  switch (metaEventName) {
    case "PageView":
      return "Pageview";
    case "Lead":
      return "SubmitForm";
    case "CompleteRegistration":
      return "CompleteRegistration";
    case "ViewContent":
    case "Stream_Click":
    default:
      return "ViewContent";
  }
}

function mapGa4EventName(metaEventName: string): string {
  switch (metaEventName) {
    case "PageView":
      return "page_view";
    case "Lead":
      return "generate_lead";
    case "CompleteRegistration":
      return "sign_up";
    case "ViewContent":
    case "Stream_Click":
      return "stream_click";
    default:
      return metaEventName.toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 40) || "custom_event";
  }
}

function pruneUndefined<T extends Record<string, unknown>>(obj: T): Record<string, unknown> {
  return Object.fromEntries(Object.entries(obj).filter(([, value]) => value !== undefined && value !== ""));
}

/**
 * Dispatches a server-side conversion event to TikTok Events API v1.3.
 * Safe no-op when TIKTOK_PIXEL_ID or TIKTOK_ACCESS_TOKEN is unset.
 */
export async function dispatchTikTokEvent(
  env: RuntimeEnv,
  event: QueuedMetaEvent,
  kind = "click"
): Promise<AdNetworkDispatchResult> {
  const accessToken = env.TIKTOK_ACCESS_TOKEN?.trim();
  if (!accessToken) {
    return { network: "tiktok", status: "skipped" };
  }
  const pixelId = await resolveSettingOrEnv(env, env.TIKTOK_PIXEL_ID, "tiktok_pixel_id");
  if (!pixelId) {
    return { network: "tiktok", status: "skipped" };
  }
  if (event.trafficQuality === "datacenter") {
    return { network: "tiktok", status: "skipped" };
  }

  const user = pruneUndefined({
    ttclid: event.attribution?.ttclid,
    ttp: event.ttp ?? event.attribution?.ttp,
    external_id: event.externalId,
    email: event.hashedEmail,
    ip: event.ip,
    user_agent: event.userAgent
  });

  const payload = {
    event_source: "web",
    event_source_id: pixelId,
    data: [
      pruneUndefined({
        event: mapTikTokEventName(event.eventName),
        event_time: event.eventTime,
        event_id: event.eventId,
        limited_data_use: event.metaLdu ? true : undefined,
        user,
        page: pruneUndefined({
          url: event.eventSourceUrl,
          referrer: event.referrer
        }),
        properties: pruneUndefined({
          content_type: "product",
          contents: [
            {
              content_id: event.isrc ?? event.slug,
              content_name: event.trackTitle,
              content_category: "music"
            }
          ],
          value: event.value,
          currency: event.currency
        })
      })
    ]
  };

  let result: AdNetworkDispatchResult;
  try {
    const response = await fetch("https://business-api.tiktok.com/open_api/v1.3/event/track/", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "Access-Token": accessToken
      },
      body: JSON.stringify(payload)
    });

    if (response.ok) {
      result = { network: "tiktok", status: "sent", httpStatus: response.status };
    } else {
      const text = await response.text().catch(() => "");
      result = {
        network: "tiktok",
        status: "failed",
        httpStatus: response.status,
        errorMessage: `TikTok Events API failed: ${response.status} ${text.slice(0, 300)}`
      };
    }
  } catch (error) {
    result = {
      network: "tiktok",
      status: "failed",
      errorMessage: error instanceof Error ? error.message : "TikTok Events API request failed"
    };
  }

  await logAdNetworkDelivery(env, "tiktok", event, kind, result);
  return result;
}

/**
 * Dispatches a server-side conversion event to GA4 Measurement Protocol.
 * Safe no-op when GA4_MEASUREMENT_ID or GA4_API_SECRET is unset.
 */
export async function dispatchGa4Event(
  env: RuntimeEnv,
  event: QueuedMetaEvent,
  kind = "click"
): Promise<AdNetworkDispatchResult> {
  const apiSecret = env.GA4_API_SECRET?.trim();
  if (!apiSecret) {
    return { network: "google", status: "skipped" };
  }
  const measurementId = await resolveSettingOrEnv(env, env.GA4_MEASUREMENT_ID, "ga4_measurement_id");
  if (!measurementId) {
    return { network: "google", status: "skipped" };
  }
  if (event.trafficQuality === "datacenter") {
    return { network: "google", status: "skipped" };
  }

  const clientId = event.externalId || event.fbp || event.eventId;
  const endpoint = `https://www.google-analytics.com/mp/collect?measurement_id=${encodeURIComponent(measurementId)}&api_secret=${encodeURIComponent(apiSecret)}`;

  const payload = pruneUndefined({
    client_id: clientId,
    timestamp_micros: String(event.eventTime * 1_000_000),
    non_personalized_ads: event.metaLdu ? true : undefined,
    events: [
      {
        name: mapGa4EventName(event.eventName),
        params: pruneUndefined({
          engagement_time_msec: 100,
          page_location: event.eventSourceUrl,
          page_referrer: event.referrer,
          slug: event.slug,
          platform: event.platform,
          artist: event.artistName,
          track_title: event.trackTitle,
          isrc: event.isrc,
          value: event.value,
          currency: event.currency,
          intent_score: event.intentScore,
          gclid: event.attribution?.gclid,
          wbraid: event.attribution?.wbraid,
          gbraid: event.attribution?.gbraid,
          campaign: event.attribution?.utmCampaign,
          source: event.attribution?.utmSource,
          medium: event.attribution?.utmMedium
        })
      }
    ]
  });

  let result: AdNetworkDispatchResult;
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload)
    });

    if (response.ok) {
      result = { network: "google", status: "sent", httpStatus: response.status };
    } else {
      const text = await response.text().catch(() => "");
      result = {
        network: "google",
        status: "failed",
        httpStatus: response.status,
        errorMessage: `GA4 MP failed: ${response.status} ${text.slice(0, 300)}`
      };
    }
  } catch (error) {
    result = {
      network: "google",
      status: "failed",
      errorMessage: error instanceof Error ? error.message : "GA4 MP request failed"
    };
  }

  await logAdNetworkDelivery(env, "google", event, kind, result);
  return result;
}

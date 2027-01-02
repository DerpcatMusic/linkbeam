import type { RuntimeEnv } from "@lib/runtime";

export interface AnalyticsEnginePoint {
  linkId: string;
  kind: string;
  platform?: string;
  country?: string;
  region?: string;
  city?: string;
  metroCode?: string;
  deviceType?: string;
  browserName?: string;
  osName?: string;
  trafficQuality?: string;
  handoffStatus?: string;
  clickNetwork?: string;
  utmCampaign?: string;
  qualified?: boolean;
  taps?: number;
  dwellMs?: number;
  audioMs?: number;
  audioPlayed?: boolean;
  intentScore?: number;
  tcpRtt?: number;
  inAppBrowser?: boolean;
  latitude?: number | null;
  longitude?: number | null;
}

/**
 * Writes a structured telemetry data point to Cloudflare Workers Analytics Engine.
 * Safe no-op when the optional `ANALYTICS` binding is absent or disabled.
 */
export function writeAnalyticsEnginePoint(env: RuntimeEnv | undefined, data: AnalyticsEnginePoint): void {
  const dataset = env?.ANALYTICS;
  if (!dataset || typeof dataset.writeDataPoint !== "function") return;

  try {
    dataset.writeDataPoint({
      indexes: [data.linkId.slice(0, 96)],
      blobs: [
        data.kind || "",
        data.platform || "",
        data.country || "",
        data.region || "",
        data.city || "",
        data.metroCode || "",
        data.deviceType || "",
        data.browserName || "",
        data.osName || "",
        data.trafficQuality || "clean",
        data.handoffStatus || "",
        data.clickNetwork || "",
        data.utmCampaign || ""
      ],
      doubles: [
        data.qualified === false ? 0 : 1,
        finiteOrZero(data.taps, 1),
        finiteOrZero(data.dwellMs, 0),
        finiteOrZero(data.audioMs, 0),
        data.audioPlayed ? 1 : 0,
        finiteOrZero(data.intentScore, 0),
        finiteOrZero(data.tcpRtt, 0),
        data.inAppBrowser ? 1 : 0,
        finiteOrZero(data.latitude, 0),
        finiteOrZero(data.longitude, 0)
      ]
    });
  } catch {
    // Analytics Engine is fire-and-forget telemetry; never disrupt request handling.
  }
}

function finiteOrZero(value: number | null | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

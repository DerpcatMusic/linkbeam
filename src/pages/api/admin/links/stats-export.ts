import type { APIRoute } from "astro";
import { json } from "@lib/http";
import { getRuntimeEnv, requireAdmin } from "@lib/runtime";
import { exportLabelGeoStats, exportLabelStats } from "@lib/stats";

/**
 * Authenticated qualified-click export for label-ops analytics (`dgm-label`).
 * Returns per-link/platform qualified clicks, distinct visitors, and raw taps joined with
 * `releaseKey`, `upc`, and `isrc`. Pass `?geo=1` to also include per-country geo breakdown.
 */
export const GET: APIRoute = async (context) => {
  const env = getRuntimeEnv(context);
  const blocked = await requireAdmin(context.request, env);
  if (blocked) return blocked;

  const rawDays = Number(context.url.searchParams.get("days") ?? "30");
  const days = Number.isFinite(rawDays) && rawDays >= 1 && rawDays <= 365 ? Math.round(rawDays) : 30;
  const includeGeo = context.url.searchParams.get("geo") === "1";

  if (includeGeo) {
    const [rows, byCountry] = await Promise.all([
      exportLabelStats(env, days),
      exportLabelGeoStats(env, days)
    ]);
    return json({ days, rows, byCountry });
  }

  const rows = await exportLabelStats(env, days);
  return json({ days, rows });
};

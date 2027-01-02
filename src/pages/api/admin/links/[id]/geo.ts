import type { APIRoute } from "astro";
import { getLinkById } from "@lib/db";
import { json, notFound } from "@lib/http";
import { getRuntimeEnv, requireAdmin } from "@lib/runtime";
import {
  getCityConversionBreakdown,
  getGeoConversionBreakdown,
  getRegionConversionBreakdown,
  type AnalyticsFilters
} from "@lib/stats";

/**
 * Fast geo drill-down payload for map & country/region/city explorer.
 * GET /api/admin/links/[id]/geo?days=30&country=&platform=
 */
export const GET: APIRoute = async (context) => {
  const env = getRuntimeEnv(context);
  const blocked = await requireAdmin(context.request, env);
  if (blocked) return blocked;

  const linkId = context.params.id ?? "";
  const link = await getLinkById(env, linkId);
  if (!link) return notFound();

  const params = context.url.searchParams;
  const rawDays = Number(params.get("days") ?? "30");
  const days = Number.isFinite(rawDays) && rawDays >= 1 && rawDays <= 365 ? Math.round(rawDays) : 30;
  const country = params.get("country")?.trim().toUpperCase() || undefined;
  const platform = params.get("platform")?.trim().toLowerCase() || undefined;
  const baseFilters: AnalyticsFilters = platform ? { platform } : {};

  const [countries, regions, cities] = await Promise.all([
    getGeoConversionBreakdown(env, link.id, days, baseFilters),
    getRegionConversionBreakdown(env, link.id, days, country, baseFilters),
    getCityConversionBreakdown(env, link.id, days, country, baseFilters)
  ]);

  return json(
    { countries, regions, cities },
    { headers: { "cache-control": "private, no-store" } }
  );
};

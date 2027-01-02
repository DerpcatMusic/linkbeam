import type { APIRoute } from "astro";
import { listLinks } from "@lib/db";
import { json } from "@lib/http";
import { getRuntimeEnv, requireAdmin } from "@lib/runtime";
import { getCatalogOverview, getLinksStatsMap } from "@lib/stats";

/**
 * Authenticated cross-catalog overview + batched per-link stats for /admin.
 * GET /api/admin/catalog-stats?days=30
 */
export const GET: APIRoute = async (context) => {
  const env = getRuntimeEnv(context);
  const blocked = await requireAdmin(context.request, env);
  if (blocked) return blocked;

  const rawDays = Number(context.url.searchParams.get("days") ?? "30");
  const days = Number.isFinite(rawDays) && rawDays >= 1 && rawDays <= 365 ? Math.round(rawDays) : 30;

  const [links, overview] = await Promise.all([
    listLinks(env),
    getCatalogOverview(env, days)
  ]);

  const statsMap = await getLinksStatsMap(env, links.map((link) => link.id));
  const linksStats = Object.fromEntries(statsMap.entries());

  return json(
    { days, overview, linksStats },
    { headers: { "cache-control": "private, no-store" } }
  );
};

import type { APIRoute } from "astro";
import { getLinkById } from "@lib/db";
import { json, notFound } from "@lib/http";
import { getRuntimeEnv, requireAdmin } from "@lib/runtime";

interface SummaryRow {
  total: number | null;
  saved: number | null;
  pending: number | null;
  failed: number | null;
  premium_count: number | null;
  free_count: number | null;
}

interface CountryRow {
  country: string;
  count: number;
  premium_count: number | null;
}

export const GET: APIRoute = async (context) => {
  const env = getRuntimeEnv(context);
  const blocked = await requireAdmin(context.request, env);
  if (blocked) return blocked;

  const link = await getLinkById(env, context.params.id ?? "");
  if (!link) return notFound();

  const [summary, countries] = await Promise.all([
    env.DB.prepare(
      `SELECT
         COUNT(*) AS total,
         COALESCE(SUM(CASE WHEN status = 'saved' THEN 1 ELSE 0 END), 0) AS saved,
         COALESCE(SUM(CASE WHEN status = 'authorized' THEN 1 ELSE 0 END), 0) AS pending,
         COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed,
         COALESCE(SUM(CASE WHEN product_tier = 'premium' THEN 1 ELSE 0 END), 0) AS premium_count,
         COALESCE(SUM(CASE WHEN product_tier IN ('free', 'open') THEN 1 ELSE 0 END), 0) AS free_count
       FROM presave_authorizations
       WHERE link_id = ?`
    )
      .bind(link.id)
      .first<SummaryRow>(),
    env.DB.prepare(
      `SELECT
         account_country AS country,
         COUNT(*) AS count,
         COALESCE(SUM(CASE WHEN product_tier = 'premium' THEN 1 ELSE 0 END), 0) AS premium_count
       FROM presave_authorizations
       WHERE link_id = ? AND account_country != ''
       GROUP BY account_country
       ORDER BY count DESC, account_country ASC`
    )
      .bind(link.id)
      .all<CountryRow>()
  ]);

  const total = Number(summary?.total ?? 0);
  const saved = Number(summary?.saved ?? 0);
  const pending = Number(summary?.pending ?? 0);
  const failed = Number(summary?.failed ?? 0);
  const premiumCount = Number(summary?.premium_count ?? 0);
  const freeCount = Number(summary?.free_count ?? 0);
  const premiumShare = total > 0 ? Math.round((premiumCount / total) * 10000) / 10000 : 0;

  const byCountry = (countries.results ?? []).map((row) => ({
    country: row.country,
    count: Number(row.count ?? 0),
    premiumCount: Number(row.premium_count ?? 0)
  }));

  return json({
    total,
    saved,
    pending,
    failed,
    premiumCount,
    freeCount,
    premiumShare,
    byCountry
  });
};

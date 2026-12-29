import type { APIRoute } from "astro";
import { listPublishedLinksForSitemap } from "@lib/db";
import { effectiveLinkMode } from "@lib/effective-mode";
import { getRuntimeEnv, publicBaseUrl } from "@lib/runtime";

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Lists published *released* fan links only — pre-release slugs are intentionally
 * omitted so unreleased catalog items never leak to crawlers.
 */
export const GET: APIRoute = async (context) => {
  const env = getRuntimeEnv(context);
  const baseUrl = publicBaseUrl(env, context.request).replace(/\/$/, "");
  const rows = await listPublishedLinksForSitemap(env);
  const liveRows = rows.filter((row) => {
    const mode = effectiveLinkMode({
      mode: row.mode,
      release_at: row.release_at,
      track: { release_at: row.track_release_at }
    } as Parameters<typeof effectiveLinkMode>[0]);
    return mode === "live";
  });

  const urls = liveRows.map((row) => {
    const loc = escapeXml(`${baseUrl}/${encodeURIComponent(row.slug)}`);
    const lastmod = (row.updated_at || row.published_at || "").slice(0, 10);
    return lastmod
      ? `  <url>\n    <loc>${loc}</loc>\n    <lastmod>${escapeXml(lastmod)}</lastmod>\n  </url>`
      : `  <url>\n    <loc>${loc}</loc>\n  </url>`;
  });

  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls,
    "</urlset>",
    ""
  ].join("\n");

  return new Response(xml, {
    headers: {
      "content-type": "application/xml; charset=utf-8",
      "cache-control": "public, max-age=3600"
    }
  });
};

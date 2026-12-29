import type { APIRoute } from "astro";
import { getRuntimeEnv, publicBaseUrl } from "@lib/runtime";

export const GET: APIRoute = async (context) => {
  const env = getRuntimeEnv(context);
  const baseUrl = publicBaseUrl(env, context.request).replace(/\/$/, "");
  const body = [
    "User-agent: *",
    "Disallow: /out/",
    "Disallow: /d/",
    "Disallow: /api/",
    "Disallow: /admin",
    "",
    `Sitemap: ${baseUrl}/sitemap.xml`,
    ""
  ].join("\n");

  return new Response(body, {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "public, max-age=3600"
    }
  });
};

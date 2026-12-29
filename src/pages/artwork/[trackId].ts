import type { APIRoute } from "astro";
import { defer, getRuntimeEnv } from "@lib/runtime";

export const GET: APIRoute = async (context) => {
  const edgeCache = typeof caches !== "undefined" ? (caches as CacheStorage & { default?: Cache }).default : undefined;
  const cacheRequest = new Request(context.request.url, { method: "GET" });
  if (edgeCache) {
    const cached = await edgeCache.match(cacheRequest);
    if (cached) return cached;
  }

  const env = getRuntimeEnv(context);
  const trackId = context.params.trackId ?? "";
  const row = await env.DB.prepare("SELECT artwork_object_key FROM tracks WHERE id = ?")
    .bind(trackId)
    .first<{ artwork_object_key: string | null }>();
  if (!row?.artwork_object_key) return new Response("Not found", { status: 404 });

  const object = await env.ARTWORK.get(row.artwork_object_key);
  if (!object) return new Response("Not found", { status: 404 });

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("etag", object.httpEtag);
  const hasVersion = new URL(context.request.url).searchParams.has("v");
  headers.set(
    "cache-control",
    hasVersion ? "public, max-age=31536000, immutable" : "public, max-age=3600"
  );
  const response = new Response(object.body, { headers });
  if (edgeCache) {
    defer(context, edgeCache.put(cacheRequest, response.clone()));
  }
  return response;
};

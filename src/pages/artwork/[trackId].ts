import type { APIRoute } from "astro";
import { defer, getRuntimeEnv } from "@lib/runtime";

const ARTWORK_KEY_CACHE_TTL = 3600;

function artworkKeyCacheKey(trackId: string): string {
  return `artwork-key:${trackId}`;
}

function normalizeEtag(tag: string): string {
  return tag.trim().replace(/^W\//i, "");
}

function etagMatches(ifNoneMatch: string | null, currentEtag: string | null): boolean {
  if (!ifNoneMatch || !currentEtag) return false;
  if (ifNoneMatch.trim() === "*") return true;
  const target = normalizeEtag(currentEtag);
  return ifNoneMatch
    .split(",")
    .map((part) => normalizeEtag(part))
    .some((candidate) => candidate === target);
}

export const GET: APIRoute = async (context) => {
  const edgeCache = typeof caches !== "undefined" ? (caches as CacheStorage & { default?: Cache }).default : undefined;
  const cacheRequest = new Request(context.request.url, { method: "GET" });
  const ifNoneMatch = context.request.headers.get("if-none-match");
  const hasVersion = new URL(context.request.url).searchParams.has("v");
  const cacheControl = hasVersion ? "public, max-age=31536000, immutable" : "public, max-age=3600";

  if (edgeCache) {
    const cached = await edgeCache.match(cacheRequest);
    if (cached) {
      const cachedEtag = cached.headers.get("etag");
      if (etagMatches(ifNoneMatch, cachedEtag)) {
        const headers = new Headers();
        if (cachedEtag) headers.set("etag", cachedEtag);
        headers.set("cache-control", cached.headers.get("cache-control") ?? cacheControl);
        headers.set("vary", "Accept");
        return new Response(null, { status: 304, headers });
      }
      return cached;
    }
  }

  const env = getRuntimeEnv(context);
  const trackId = context.params.trackId ?? "";
  if (!trackId) return new Response("Not found", { status: 404 });

  let objectKey: string | null = null;
  if (env.LINK_CACHE && typeof env.LINK_CACHE.get === "function") {
    try {
      objectKey = await env.LINK_CACHE.get(artworkKeyCacheKey(trackId));
    } catch {
      objectKey = null;
    }
  }

  if (!objectKey) {
    const row = await env.DB.prepare("SELECT artwork_object_key FROM tracks WHERE id = ?")
      .bind(trackId)
      .first<{ artwork_object_key: string | null }>();
    if (!row?.artwork_object_key) return new Response("Not found", { status: 404 });
    objectKey = row.artwork_object_key;
    if (env.LINK_CACHE && typeof env.LINK_CACHE.put === "function") {
      try {
        await env.LINK_CACHE.put(artworkKeyCacheKey(trackId), objectKey, {
          expirationTtl: ARTWORK_KEY_CACHE_TTL
        });
      } catch {
        // non-fatal cache write failure
      }
    }
  }

  const object = await env.ARTWORK.get(objectKey);
  if (!object) return new Response("Not found", { status: 404 });

  if (etagMatches(ifNoneMatch, object.httpEtag)) {
    if (object.body && typeof object.body.cancel === "function") {
      await object.body.cancel().catch(() => {});
    }
    const headers = new Headers();
    headers.set("etag", object.httpEtag);
    headers.set("cache-control", cacheControl);
    headers.set("vary", "Accept");
    return new Response(null, { status: 304, headers });
  }

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("etag", object.httpEtag);
  headers.set("cache-control", cacheControl);
  headers.set("vary", "Accept");

  const response = new Response(object.body, { headers });
  if (edgeCache) {
    defer(context, edgeCache.put(cacheRequest, response.clone()));
  }
  return response;
};

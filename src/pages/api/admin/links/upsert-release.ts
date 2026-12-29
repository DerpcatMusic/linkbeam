import type { APIRoute } from "astro";
import { cacheArtwork } from "@lib/artwork";
import { createLink, getLinkByReleaseKey, purgeTrackLinkCaches, setTrackArtworkObject, updateLink, upsertTrackFromImport } from "@lib/db";
import { badRequest, json, readJson } from "@lib/http";
import { getRuntimeEnv, requireAdmin } from "@lib/runtime";
import { upsertReleaseBodySchema } from "@lib/validation";

/**
 * Idempotent label-engine bridge keyed by `releaseKey`.
 * Supports multiple waterfall UPCs sharing the same focus recording ISRC while keeping
 * independent release dates (`links.release_at`), modes, slugs, and click ledgers.
 */
export const POST: APIRoute = async (context) => {
  const env = getRuntimeEnv(context);
  const blocked = await requireAdmin(context.request, env);
  if (blocked) return blocked;

  try {
    const body = upsertReleaseBodySchema.parse(await readJson<unknown>(context.request));
    const sourceUrl =
      body.destinations.spotify ||
      body.destinations.apple ||
      body.destinations.deezer ||
      (body.isrc ? `isrc:${body.isrc}` : `release:${body.releaseKey}`);

    const track = await upsertTrackFromImport(env, {
      provider: "label-bridge",
      sourceUrl,
      isrc: body.isrc ?? undefined,
      title: body.title,
      artistName: body.artistName,
      artistNames: body.artistNames,
      artworkUrl: body.artworkUrl ?? undefined,
      destinations: body.destinations
    });

    let artworkCached = Boolean(track.artwork_object_key);
    let artworkError: string | undefined;
    if (body.artworkUrl) {
      try {
        const artworkKey = await cacheArtwork(
          env,
          {
            provider: "label-bridge",
            sourceUrl,
            title: body.title,
            artistName: body.artistName,
            artworkUrl: body.artworkUrl,
            destinations: body.destinations
          },
          track
        );
        if (artworkKey) {
          await setTrackArtworkObject(env, track.id, artworkKey);
          track.artwork_object_key = artworkKey;
          artworkCached = true;
        } else {
          artworkError = "Artwork fetch did not return a cacheable image.";
        }
      } catch (err) {
        artworkError = err instanceof Error ? err.message : "Artwork cache failed.";
      }
    }

    const linkName = body.linkName?.trim() || `${body.title} — ${body.artistName}`;
    const existing = await getLinkByReleaseKey(env, body.releaseKey);
    const link = existing
      ? await updateLink(env, existing.id, {
          linkName,
          slug: body.slug,
          mode: body.mode,
          status: body.status,
          releaseKey: body.releaseKey,
          upc: body.upc ?? null,
          releaseAt: body.releaseAt ?? null,
          spotifyOpenBehavior: body.spotifyOpenBehavior,
          destinations: body.destinations
        })
      : await createLink(env, {
          linkName,
          slug: body.slug,
          trackId: track.id,
          mode: body.mode,
          status: body.status,
          releaseKey: body.releaseKey,
          upc: body.upc ?? null,
          releaseAt: body.releaseAt ?? null,
          spotifyOpenBehavior: body.spotifyOpenBehavior,
          destinations: body.destinations
        });

    await purgeTrackLinkCaches(env, track.id);

    return json(
      { link, created: !existing, artworkCached, ...(artworkError ? { artworkError } : {}) },
      { status: existing ? 200 : 201 }
    );
  } catch (error) {
    if (error instanceof Response) return error;
    return badRequest(error instanceof Error ? error.message : "Release upsert failed.");
  }
};

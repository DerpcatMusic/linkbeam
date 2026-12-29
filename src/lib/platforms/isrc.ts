import { z } from "zod";
import type { ImportedTrack } from "@lib/types";
import type { RuntimeEnv } from "@lib/runtime";
import { safeFetchResponse } from "@lib/safe-fetch";
import { normalizeIsrc } from "@lib/id";
import { lookupAppleByUpc } from "./apple";
import { backfillDestinations } from "./backfill";

const deezerTrackSchema = z.object({
  id: z.number(),
  title: z.string(),
  isrc: z.string().optional(),
  link: z.string(),
  release_date: z.string().optional(),
  artist: z.object({ name: z.string() }).optional(),
  album: z.object({ cover_big: z.string().optional() }).optional(),
  error: z.object({ message: z.string() }).optional()
});

const spotifySearchSchema = z.object({
  tracks: z.object({
    items: z.array(
      z.object({
        name: z.string(),
        external_urls: z.object({ spotify: z.string().optional() }).optional(),
        artists: z.array(z.object({ name: z.string() })).default([]),
        album: z.object({
          release_date: z.string().optional(),
          images: z.array(z.object({ url: z.string(), width: z.number().nullable().optional() })).optional()
        }).optional()
      })
    )
  }).optional()
});

async function searchSpotifyByIsrc(env: RuntimeEnv | undefined, isrc: string): Promise<string | undefined> {
  if (!env?.SPOTIFY_CLIENT_ID || !env?.SPOTIFY_CLIENT_SECRET) return undefined;
  try {
    const credentials = btoa(`${env.SPOTIFY_CLIENT_ID}:${env.SPOTIFY_CLIENT_SECRET}`);
    const tokenRes = await safeFetchResponse("https://accounts.spotify.com/api/token", {
      maxBytes: 256_000,
      timeoutMs: 8_000,
      allowedHosts: ["accounts.spotify.com"],
      init: {
        method: "POST",
        headers: {
          authorization: `Basic ${credentials}`,
          "content-type": "application/x-www-form-urlencoded"
        },
        body: "grant_type=client_credentials"
      }
    });
    if (!tokenRes.ok) return undefined;
    const tokenJson = (await tokenRes.json()) as { access_token?: string };
    if (!tokenJson.access_token) return undefined;

    const searchRes = await safeFetchResponse(
      `https://api.spotify.com/v1/search?q=${encodeURIComponent(`isrc:${isrc}`)}&type=track&limit=1`,
      {
        maxBytes: 1_000_000,
        timeoutMs: 8_000,
        allowedHosts: ["api.spotify.com"],
        init: {
          headers: { authorization: `Bearer ${tokenJson.access_token}` }
        }
      }
    );
    if (!searchRes.ok) return undefined;
    const parsed = spotifySearchSchema.parse(await searchRes.json());
    return parsed.tracks?.items[0]?.external_urls?.spotify;
  } catch {
    return undefined;
  }
}

export async function importFromIsrc(
  input: string,
  options: { env?: RuntimeEnv; upc?: string } = {}
): Promise<ImportedTrack> {
  const isrc = normalizeIsrc(input);
  const response = await safeFetchResponse(`https://api.deezer.com/track/isrc:${isrc}`, {
    maxBytes: 2_000_000,
    timeoutMs: 8_000,
    allowedHosts: ["api.deezer.com"]
  });
  const data = deezerTrackSchema.parse(await response.json());
  if (data.error) throw new Error(data.error.message || "ISRC not found on Deezer.");

  const destinations: ImportedTrack["destinations"] = { deezer: data.link };
  let artworkUrl = data.album?.cover_big;
  let releaseAt = data.release_date;

  if (options.upc) {
    try {
      const apple = await lookupAppleByUpc(options.upc, data.title, data.artist?.name);
      if (apple.appleUrl) destinations.apple = apple.appleUrl;
      if (!artworkUrl && apple.artworkUrl) artworkUrl = apple.artworkUrl;
      if (!releaseAt && apple.releaseAt) releaseAt = apple.releaseAt;
    } catch {
      // Leave Apple for backfill if UPC lookup fails.
    }
  }

  const spotifyUrl = await searchSpotifyByIsrc(options.env, isrc);
  if (spotifyUrl) destinations.spotify = spotifyUrl;

  const deezerImported: ImportedTrack = {
    provider: "isrc",
    sourceUrl: `isrc:${isrc}`,
    isrc,
    title: data.title,
    artistName: data.artist?.name,
    artistNames: data.artist?.name ? [data.artist.name] : undefined,
    artworkUrl,
    releaseAt,
    destinations
  };

  return backfillDestinations(deezerImported);
}

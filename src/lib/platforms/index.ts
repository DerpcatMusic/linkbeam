import type { ImportedTrack } from "@lib/types";
import type { RuntimeEnv } from "@lib/runtime";
import { isBareIsrc } from "@lib/id";
import { importApple, isAppleUrl, lookupAppleByUpc } from "./apple";
import { backfillDestinations } from "./backfill";
import { importFromIsrc } from "./isrc";
import { importOpenGraph } from "./open-graph";
import { importSpotify, isSpotifyUrl } from "./spotify";
import { importYouTube, isYouTubeUrl } from "./youtube";
export { importTooLostTrack } from "./toolost";

export async function importTrackFromUrl(env: RuntimeEnv, sourceUrl: string): Promise<ImportedTrack> {
  const url = new URL(sourceUrl);
  if (isSpotifyUrl(url)) return importSpotify(env, sourceUrl);
  if (isAppleUrl(url)) return importApple(sourceUrl);
  if (isYouTubeUrl(url)) return importYouTube(sourceUrl);
  return importOpenGraph(sourceUrl);
}

export async function importTrackFromInput(
  env: RuntimeEnv,
  input: string,
  options: { upc?: string } = {}
): Promise<ImportedTrack> {
  const trimmed = input.trim();
  if (!trimmed) throw new Error("Import input is required.");

  if (isBareIsrc(trimmed)) return importFromIsrc(trimmed, { env, upc: options.upc });

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error("Import input must be a URL or ISRC.");
  }

  const imported = await importTrackFromUrl(env, url.toString());
  const destinations = { ...imported.destinations };

  if (options.upc && !destinations.apple) {
    try {
      const apple = await lookupAppleByUpc(options.upc, imported.title, imported.artistName);
      if (apple.appleUrl) destinations.apple = apple.appleUrl;
    } catch {
      // Fall through to backfill below.
    }
  }

  return backfillDestinations({ ...imported, destinations });
}

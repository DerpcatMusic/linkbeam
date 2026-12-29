import type { ImportedTrack } from "@lib/types";
import { searchAppleMusic } from "./apple";
import { isYouTubeSearchUrl, searchYouTubeMusic } from "./youtube";

function artistLabel(track: ImportedTrack): string | undefined {
  return track.artistName ?? track.artistNames?.join(", ");
}

// Backfill verified direct track destinations from public Apple Music and YouTube Music
// endpoints. Never save a generic search-results page as a destination URL.
export async function backfillDestinations(track: ImportedTrack): Promise<ImportedTrack> {
  const artist = artistLabel(track);
  if (!track.title || !artist) return track;

  const destinations = { ...track.destinations };

  if (!destinations.apple) {
    try {
      const apple = await searchAppleMusic(track.title, artist);
      if (apple) destinations.apple = apple;
    } catch {
      // Leave Apple unset rather than failing the whole import.
    }
  }

  if (destinations.youtube && isYouTubeSearchUrl(destinations.youtube)) {
    delete destinations.youtube;
  }

  if (!destinations.youtube) {
    try {
      const youtube = await searchYouTubeMusic(track.title, artist);
      if (youtube) {
        destinations.youtube = youtube;
      }
    } catch {
      // Leave YouTube unset rather than falling back to a search page.
    }
  }

  return { ...track, destinations };
}

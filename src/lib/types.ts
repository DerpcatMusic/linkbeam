import type { ButtonStyle, PageBackgroundStyle } from "@lib/page-style";
import type { PageStyleOptions } from "@lib/page-style-options";

export type LinkMode = "presave" | "live";
export type LinkStatus = "draft" | "published" | "archived";
export type SpotifyOpenBehavior = "web" | "playlist_context" | "app_first";
export type MetaPageEventName = "PageView" | "ViewContent";
export type MetaClickEventName = "ViewContent" | "Lead" | "Stream_Click";

export type { ButtonStyle, PageBackgroundStyle, PageStyleOptions };

export type Platform =
  | "spotify"
  | "apple"
  | "youtube"
  | "soundcloud"
  | "bandcamp"
  | "deezer"
  | "tidal"
  | "amazon"
  | "other";

export interface TrackPalette {
  backgroundBase?: RgbaColor;
  backgroundTintedBase?: RgbaColor;
  textBase?: RgbaColor;
  textBrightAccent?: RgbaColor;
  textSubdued?: RgbaColor;
}

export interface RgbaColor {
  alpha: number;
  red: number;
  green: number;
  blue: number;
}

export interface Track {
  id: string;
  isrc: string | null;
  title: string;
  artist_id: string | null;
  artist_name: string;
  artist_names: string[];
  artwork_url: string | null;
  artwork_object_key: string | null;
  source_url: string | null;
  source_provider: string;
  release_at: string | null;
  live_at: string | null;
  palette: string | null;
  updated_at?: string | null;
}

export interface Destination {
  id: string;
  link_id: string;
  platform: Platform;
  label: string;
  url: string;
  sort_order: number;
  is_primary: number;
}

export type TrafficQuality = "clean" | "datacenter" | "tz_mismatch" | "gpc_limited" | "eu_anon";
export type HandoffStatus = "" | "app_opened" | "web_fallback" | "bounced" | "web_direct";
export type AdNetwork = "meta" | "tiktok" | "google" | "snap" | "reddit" | "organic";

export interface GeoRoutingRule {
  country: string;
  preferredPlatform?: Platform;
  urlOverrides?: Partial<Record<Platform, string>>;
}

export interface SmartLink {
  id: string;
  track_id: string;
  link_name: string;
  slug: string;
  mode: LinkMode;
  status: LinkStatus;
  view_event_name: string;
  click_event_name: string | null;
  paid_click_event_name: string;
  learning_click_event_name: MetaClickEventName | null;
  spotify_open_behavior: SpotifyOpenBehavior;
  spotify_context_url: string | null;
  page_background_style: PageBackgroundStyle;
  button_style: ButtonStyle;
  page_style_options: PageStyleOptions;
  preview_audio_url?: string | null;
  geo_routing_json?: string | null;
  oauth_presave_enabled?: boolean;
  spotify_track_uri?: string | null;
  release_key?: string | null;
  upc?: string | null;
  release_at?: string | null;
  created_at: string;
  updated_at: string;
  published_at: string | null;
  track: Track;
  destinations: Destination[];
}

export interface ImportedTrack {
  provider: string;
  sourceUrl: string;
  isrc?: string;
  title?: string;
  artistName?: string;
  artistNames?: string[];
  artworkUrl?: string;
  releaseAt?: string;
  liveAt?: string;
  palette?: TrackPalette;
  destinations: Partial<Record<Platform, string>>;
}

export const platformLabels: Record<Platform, string> = {
  spotify: "Spotify",
  apple: "Apple Music",
  youtube: "YouTube Music",
  soundcloud: "SoundCloud",
  bandcamp: "Bandcamp",
  deezer: "Deezer",
  tidal: "TIDAL",
  amazon: "Amazon Music",
  other: "Listen"
};

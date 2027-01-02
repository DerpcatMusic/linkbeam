import { isInAppBrowserUserAgent } from "@lib/client-info";
import { parseSpotifyResource, spotifyAppUri, spotifyWebUrlWithContext } from "@lib/spotify-links";
import type { Destination, GeoRoutingRule, Platform, SmartLink, SpotifyOpenBehavior } from "@lib/types";

export interface DeepLinkOptions {
  spotifyContextUrl?: string | null;
  spotifyOpenBehavior?: SpotifyOpenBehavior;
}

export interface ResolvedDeepLink {
  appUri: string | null;
  fallbackUrl: string;
  isInAppBrowser: boolean;
}

function buildAndroidIntent(hostAndPath: string, scheme: string, pkg: string, fallbackUrl: string): string {
  const cleanTarget = hostAndPath.replace(/^\/+/, "");
  return `intent://${cleanTarget}#Intent;scheme=${scheme};package=${pkg};S.browser_fallback_url=${encodeURIComponent(fallbackUrl)};end`;
}

export function resolveDeepLink(
  platform: Platform,
  rawUrl: string,
  userAgent: string,
  options: DeepLinkOptions = {}
): ResolvedDeepLink {
  const isAndroid = /Android/i.test(userAgent);
  const isIos = /iPhone|iPad|iPod/i.test(userAgent);
  const isMobile = isAndroid || isIos;
  const isInAppBrowser = isInAppBrowserUserAgent(userAgent);

  let parsed: URL | null = null;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { appUri: null, fallbackUrl: rawUrl, isInAppBrowser };
  }

  switch (platform) {
    case "spotify": {
      const fallbackUrl =
        options.spotifyOpenBehavior === "playlist_context" || options.spotifyOpenBehavior === "app_first"
          ? spotifyWebUrlWithContext(rawUrl, options.spotifyContextUrl)
          : rawUrl;
      const resource = parseSpotifyResource(rawUrl);
      if (!resource) return { appUri: null, fallbackUrl, isInAppBrowser };
      if (isAndroid) {
        const target = new URL(fallbackUrl);
        return {
          appUri: buildAndroidIntent(
            `${target.host}${target.pathname}${target.search}`,
            "https",
            "com.spotify.music",
            fallbackUrl
          ),
          fallbackUrl,
          isInAppBrowser
        };
      }
      return {
        appUri: spotifyAppUri(rawUrl, options.spotifyContextUrl),
        fallbackUrl,
        isInAppBrowser
      };
    }

    case "apple": {
      if (!/(^|\.)music\.apple\.com$/i.test(parsed.hostname)) {
        return { appUri: null, fallbackUrl: rawUrl, isInAppBrowser };
      }
      const hostPath = `${parsed.host}${parsed.pathname}${parsed.search}`;
      if (isAndroid) {
        return {
          appUri: buildAndroidIntent(hostPath, "https", "com.apple.android.music", rawUrl),
          fallbackUrl: rawUrl,
          isInAppBrowser
        };
      }
      return {
        appUri: isMobile ? `music://${hostPath}` : null,
        fallbackUrl: rawUrl,
        isInAppBrowser
      };
    }

    case "youtube": {
      const isYtMusic = /^music\.youtube\.com$/i.test(parsed.hostname);
      const isYt = isYtMusic || /(^|\.)youtube\.com$/i.test(parsed.hostname) || /^youtu\.be$/i.test(parsed.hostname);
      if (!isYt) return { appUri: null, fallbackUrl: rawUrl, isInAppBrowser };

      let targetHostPath = `${parsed.host}${parsed.pathname}${parsed.search}`;
      let iosUri: string | null = null;
      if (/^youtu\.be$/i.test(parsed.hostname)) {
        const videoId = parsed.pathname.replace(/^\/+/, "").split("/")[0];
        if (videoId) {
          targetHostPath = `www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
          iosUri = `vnd.youtube://watch?v=${encodeURIComponent(videoId)}`;
        }
      } else {
        iosUri = `vnd.youtube://${parsed.host}${parsed.pathname}${parsed.search}`;
      }

      if (isAndroid) {
        const pkg = isYtMusic ? "com.google.android.apps.youtube.music" : "com.google.android.youtube";
        return {
          appUri: buildAndroidIntent(targetHostPath, "https", pkg, rawUrl),
          fallbackUrl: rawUrl,
          isInAppBrowser
        };
      }
      return {
        appUri: isMobile ? iosUri : null,
        fallbackUrl: rawUrl,
        isInAppBrowser
      };
    }

    case "tidal": {
      if (!/(^|\.)tidal\.com$/i.test(parsed.hostname)) {
        return { appUri: null, fallbackUrl: rawUrl, isInAppBrowser };
      }
      const match = parsed.pathname.match(/\/(?:browse\/)?(track|album|playlist|artist|video)\/([A-Za-z0-9_-]+)/i);
      if (!match) return { appUri: null, fallbackUrl: rawUrl, isInAppBrowser };
      const path = `${match[1].toLowerCase()}/${match[2]}`;
      if (isAndroid) {
        return {
          appUri: buildAndroidIntent(path, "tidal", "com.aspiro.tidal", rawUrl),
          fallbackUrl: rawUrl,
          isInAppBrowser
        };
      }
      return {
        appUri: isMobile ? `tidal://${path}` : null,
        fallbackUrl: rawUrl,
        isInAppBrowser
      };
    }

    case "deezer": {
      if (!/(^|\.)deezer\.com$/i.test(parsed.hostname)) {
        return { appUri: null, fallbackUrl: rawUrl, isInAppBrowser };
      }
      const match = parsed.pathname.match(/\/(?:[a-z]{2}\/)?(track|album|playlist|artist)\/(\d+)/i);
      if (!match) return { appUri: null, fallbackUrl: rawUrl, isInAppBrowser };
      const path = `www.deezer.com/${match[1].toLowerCase()}/${match[2]}`;
      if (isAndroid) {
        return {
          appUri: buildAndroidIntent(path, "deezer", "deezer.android.app", rawUrl),
          fallbackUrl: rawUrl,
          isInAppBrowser
        };
      }
      return {
        appUri: isMobile ? `deezer://${path}` : null,
        fallbackUrl: rawUrl,
        isInAppBrowser
      };
    }

    case "soundcloud": {
      if (!/(^|\.)soundcloud\.com$/i.test(parsed.hostname)) {
        return { appUri: null, fallbackUrl: rawUrl, isInAppBrowser };
      }
      const cleanPath = parsed.pathname.replace(/^\/+/, "");
      if (!cleanPath) return { appUri: null, fallbackUrl: rawUrl, isInAppBrowser };
      if (isAndroid) {
        return {
          appUri: buildAndroidIntent(`${parsed.host}/${cleanPath}${parsed.search}`, "https", "com.soundcloud.android", rawUrl),
          fallbackUrl: rawUrl,
          isInAppBrowser
        };
      }
      return {
        appUri: isMobile ? `soundcloud://${cleanPath}` : null,
        fallbackUrl: rawUrl,
        isInAppBrowser
      };
    }

    default:
      return { appUri: null, fallbackUrl: rawUrl, isInAppBrowser };
  }
}

export interface GeoRoutingResult {
  destinations: Destination[];
  preferredPlatform?: Platform;
  matchedRule?: GeoRoutingRule;
}

function parseGeoRoutingRules(raw: string | null | undefined): GeoRoutingRule[] {
  if (!raw || !raw.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (item): item is GeoRoutingRule =>
          Boolean(item) && typeof item === "object" && typeof (item as GeoRoutingRule).country === "string"
      );
    }
    if (parsed && typeof parsed === "object") {
      return Object.entries(parsed as Record<string, unknown>)
        .filter(([, value]) => Boolean(value) && typeof value === "object")
        .map(([country, value]) => ({
          country,
          preferredPlatform: (value as Omit<GeoRoutingRule, "country">).preferredPlatform,
          urlOverrides: (value as Omit<GeoRoutingRule, "country">).urlOverrides
        }));
    }
    return [];
  } catch {
    return [];
  }
}

function isValidHttpUrl(value: string | undefined): value is string {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

export function applyGeoRouting(
  link: Pick<SmartLink, "geo_routing_json" | "destinations">,
  country: string | null | undefined
): GeoRoutingResult {
  const baseDestinations = link.destinations.map((dest) => ({ ...dest }));
  const normalizedCountry = country?.trim().toUpperCase() ?? "";
  if (!normalizedCountry) return { destinations: baseDestinations };

  const rules = parseGeoRoutingRules(link.geo_routing_json);
  if (rules.length === 0) return { destinations: baseDestinations };

  const matchedRule =
    rules.find((rule) => rule.country.trim().toUpperCase() === normalizedCountry) ??
    rules.find((rule) => {
      const code = rule.country.trim().toUpperCase();
      return code === "*" || code === "DEFAULT";
    });

  if (!matchedRule) return { destinations: baseDestinations };

  const overrides = matchedRule.urlOverrides ?? {};
  const destinations = baseDestinations.map((dest) => {
    const overrideUrl = overrides[dest.platform];
    return isValidHttpUrl(overrideUrl) ? { ...dest, url: overrideUrl } : dest;
  });

  const preferredPlatform =
    matchedRule.preferredPlatform && destinations.some((dest) => dest.platform === matchedRule.preferredPlatform)
      ? matchedRule.preferredPlatform
      : undefined;

  return {
    destinations,
    preferredPlatform,
    matchedRule
  };
}

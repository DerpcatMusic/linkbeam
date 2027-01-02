import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const { mockWorkerEnv } = vi.hoisted(() => ({
  mockWorkerEnv: {} as Record<string, unknown>
}));

vi.mock("cloudflare:workers", () => ({
  env: mockWorkerEnv
}));

import { clientInfoFromRequest } from "../src/lib/client-info";
import { dailyAnonymousVisitorHash, resolveConsent } from "../src/lib/consent";
import { applyGeoRouting, resolveDeepLink } from "../src/lib/deep-links";
import {
  classifyTrafficQuality,
  computeIntentScore,
  intentValueMultiplier,
  isDatacenterAsn,
  isTimezoneMismatch
} from "../src/lib/traffic-quality";
import { dispatchGa4Event, dispatchTikTokEvent } from "../src/lib/ad-networks";
import {
  buildMetaPayload,
  detectClickNetwork,
  getMetaCookiesToSet,
  queueMetaEvent,
  trackingAttribution,
  VISITOR_COOKIE_MAX_AGE,
  type ConversionQueueMessage,
  type QueuedMetaEvent
} from "../src/lib/tracking";
import { recordMetricEvent } from "../src/lib/metrics";
import { createLink, upsertTrackFromImport } from "../src/lib/db";
import { POST as handleEngage } from "../src/pages/api/engage";
import type { RuntimeEnv } from "../src/lib/runtime";
import type { SmartLink } from "../src/lib/types";

function withCf(request: Request, cf: Record<string, unknown>): Request {
  Object.defineProperty(request, "cf", { value: cf, configurable: true });
  return request;
}

function createSqliteD1(): { db: D1Database; raw: DatabaseSync } {
  const raw = new DatabaseSync(":memory:");
  const migrationsDir = resolve(import.meta.dirname, "../migrations");
  const files = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) {
    raw.exec(readFileSync(resolve(migrationsDir, file), "utf8"));
  }

  const makeStmt = (sql: string, bindings: unknown[] = []) => ({
    bind: (...next: unknown[]) => makeStmt(sql, next),
    first: async <T = unknown>() => {
      const row = raw.prepare(sql).get(...(bindings as never[])) as T | undefined;
      return row ?? null;
    },
    all: async <T = unknown>() => {
      const results = raw.prepare(sql).all(...(bindings as never[])) as T[];
      return { results, success: true, meta: {} };
    },
    run: async () => {
      const res = raw.prepare(sql).run(...(bindings as never[]));
      return { success: true, meta: { changes: Number(res.changes) } };
    }
  });

  const db = {
    prepare: (sql: string) => makeStmt(sql),
    batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => Promise.all(stmts.map((s) => s.run()))
  } as unknown as D1Database;

  return { db, raw };
}

function createMemoryKv(): KVNamespace {
  const store = new Map<string, string>();
  return {
    get: async (key: string, type?: string) => {
      const val = store.get(key);
      if (val === undefined) return null;
      return type === "json" ? JSON.parse(val) : val;
    },
    put: async (key: string, value: string) => {
      store.set(key, value);
    },
    delete: async (key: string) => {
      store.delete(key);
    }
  } as unknown as KVNamespace;
}

function sampleLink(overrides: Partial<SmartLink> = {}): SmartLink {
  return {
    id: "lnk_conv",
    track_id: "trk_conv",
    link_name: "Test Release",
    slug: "test-release",
    mode: "live",
    status: "published",
    view_event_name: "ViewContent",
    click_event_name: null,
    paid_click_event_name: "Stream_Click_Paid",
    learning_click_event_name: null,
    spotify_open_behavior: "app_first",
    spotify_context_url: null,
    page_background_style: "blur",
    button_style: "monochrome",
    page_style_options: {
      blur: { intensity: 1, saturate: 1 },
      ascii: { density: "md", contrast: 0.7, motion: "live" },
      mesh: { speed: 1, intensity: 1 },
      aurora: { speed: 1, intensity: 1, blur: 1 },
      vinyl: { speed: 1, intensity: 1 }
    },
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    published_at: "2026-01-01T00:00:00Z",
    track: {
      id: "trk_conv",
      isrc: "USRC17607839",
      title: "Night Drive",
      artist_id: null,
      artist_name: "Derpcat",
      artist_names: ["Derpcat"],
      artwork_url: null,
      artwork_object_key: null,
      source_url: null,
      source_provider: "manual",
      release_at: null,
      live_at: null,
      palette: null
    },
    destinations: [
      {
        id: "dst_sp",
        link_id: "lnk_conv",
        platform: "spotify",
        label: "Spotify",
        url: "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT",
        sort_order: 0,
        is_primary: 1
      },
      {
        id: "dst_am",
        link_id: "lnk_conv",
        platform: "apple",
        label: "Apple Music",
        url: "https://music.apple.com/us/album/night-drive/123456?i=7890",
        sort_order: 1,
        is_primary: 0
      },
      {
        id: "dst_dz",
        link_id: "lnk_conv",
        platform: "deezer",
        label: "Deezer",
        url: "https://www.deezer.com/us/track/987654321",
        sort_order: 2,
        is_primary: 0
      }
    ],
    ...overrides
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("enriched edge geo & in-app browser extraction", () => {
  it("extracts metroCode, coordinates, tcpRtt, isEuCountry, and inAppBrowser", () => {
    const req = withCf(
      new Request("https://links.test/night-drive", {
        headers: {
          "user-agent":
            "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Snapchat/13.12.0"
        }
      }),
      {
        country: "DE",
        city: "Berlin",
        region: "Berlin",
        metroCode: "276001",
        latitude: "52.5200",
        longitude: "13.4050",
        clientTcpRtt: 18,
        isEUCountry: "1"
      }
    );

    const info = clientInfoFromRequest(req);
    expect(info.metroCode).toBe("276001");
    expect(info.latitude).toBeCloseTo(52.52);
    expect(info.longitude).toBeCloseTo(13.405);
    expect(info.tcpRtt).toBe(18);
    expect(info.isEuCountry).toBe(true);
    expect(info.inAppBrowser).toBe(true);
    expect(info.browserName).toBe("Snapchat");
  });

  it("distinguishes normal browsers from social in-app WebViews", () => {
    const webViews = [
      "Mozilla/5.0 Instagram 352.0.0.21.98",
      "Mozilla/5.0 [FBAN/FBIOS;FBAV/488.0.0]",
      "Mozilla/5.0 BytedanceWebview/1.0 Musical_ly_37.1.0",
      "Mozilla/5.0 Line/14.2.0",
      "Mozilla/5.0 Twitter for iPhone"
    ];
    for (const ua of webViews) {
      expect(clientInfoFromRequest(new Request("https://links.test/s", { headers: { "user-agent": ua } })).inAppBrowser).toBe(true);
    }

    const safari = clientInfoFromRequest(
      new Request("https://links.test/s", {
        headers: {
          "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1"
        }
      })
    );
    expect(safari.inAppBrowser).toBe(false);
    expect(safari.isEuCountry).toBe(false);
    expect(safari.latitude).toBeNull();
    expect(safari.longitude).toBeNull();
  });
});

describe("datacenter ASN, timezone mismatch, and intent scoring", () => {
  it("flags cloud/datacenter ASNs and orgs while never blocking mobile/residential ISPs", () => {
    expect(isDatacenterAsn(16509, "Amazon.com, Inc.")).toBe(true);
    expect(isDatacenterAsn("14061", "DigitalOcean, LLC")).toBe(true);
    expect(isDatacenterAsn(24940, "Hetzner Online GmbH")).toBe(true);
    expect(isDatacenterAsn(16276, "OVH SAS")).toBe(true);
    expect(isDatacenterAsn(63949, "Akamai Connected Cloud")).toBe(true);
    expect(isDatacenterAsn(20473, "The Constant Company, LLC")).toBe(true);
    expect(isDatacenterAsn(9009, "M247 Europe SRL")).toBe(true);
    expect(isDatacenterAsn(60781, "LeaseWeb Netherlands B.V.")).toBe(true);
    expect(isDatacenterAsn(null, "Google Cloud")).toBe(true);

    // Residential & mobile ISPs must remain clean
    expect(isDatacenterAsn(7922, "Comcast Cable Communications, LLC")).toBe(false);
    expect(isDatacenterAsn(7018, "AT&T Services, Inc.")).toBe(false);
    expect(isDatacenterAsn(22394, "Cellco Partnership DBA Verizon Wireless")).toBe(false);
    expect(isDatacenterAsn(21928, "T-Mobile USA, Inc.")).toBe(false);
    expect(isDatacenterAsn(3320, "Deutsche Telekom AG")).toBe(false);
    expect(isDatacenterAsn(32934, "Meta Platforms, Inc.")).toBe(false);
  });

  it("detects large timezone mismatches while tolerating matching or adjacent zones", () => {
    expect(isTimezoneMismatch("America/New_York", "America/New_York")).toBe(false);
    expect(isTimezoneMismatch("America/New_York", "America/Chicago")).toBe(false); // 1h diff
    expect(isTimezoneMismatch("America/New_York", "Asia/Manila")).toBe(true); // 12-13h diff
    expect(isTimezoneMismatch("Europe/London", "America/Los_Angeles")).toBe(true); // 8h diff
    expect(isTimezoneMismatch("America/New_York", "")).toBe(false);
    expect(isTimezoneMismatch(undefined, "Asia/Tokyo")).toBe(false);
  });

  it("classifies traffic quality accurately across datacenter, GPC, EU anon, tz mismatch, and clean", () => {
    const dcReq = withCf(new Request("https://links.test/s"), { asn: 16509, asOrganization: "Amazon.com, Inc." });
    expect(classifyTrafficQuality(dcReq)).toBe("datacenter");

    const gpcReq = new Request("https://links.test/s", { headers: { "sec-gpc": "1" } });
    expect(classifyTrafficQuality(gpcReq)).toBe("gpc_limited");

    const euReq = withCf(new Request("https://links.test/s"), { isEUCountry: "1", asn: 3320 });
    expect(classifyTrafficQuality(euReq)).toBe("eu_anon");

    const tzReq = withCf(new Request("https://links.test/s"), {
      asn: 7922,
      asOrganization: "Comcast",
      timezone: "America/New_York"
    });
    expect(classifyTrafficQuality(tzReq, "Asia/Tokyo")).toBe("tz_mismatch");
    expect(classifyTrafficQuality(tzReq, "America/New_York")).toBe("clean");
  });

  it("computes intent scores and value multipliers accurately", () => {
    // High-intent superfan: 10s+ audio & app opened => 90-100
    const highIntent = computeIntentScore({
      dwellMs: 12_000,
      audioMs: 12_000,
      audioPlayed: true,
      handoffStatus: "app_opened",
      trafficQuality: "clean"
    });
    expect(highIntent).toBeGreaterThanOrEqual(90);
    expect(highIntent).toBeLessThanOrEqual(100);

    // Sub-600ms misclick => 15
    expect(computeIntentScore({ dwellMs: 320, audioPlayed: false, handoffStatus: "web_direct" })).toBe(15);

    // Datacenter => 0
    expect(computeIntentScore({ dwellMs: 20_000, audioMs: 15_000, audioPlayed: true, handoffStatus: "app_opened", trafficQuality: "datacenter" })).toBe(0);

    // Multiplier range [0.5, 2.5]
    expect(intentValueMultiplier(0)).toBe(0.5);
    expect(intentValueMultiplier(50)).toBe(1.5);
    expect(intentValueMultiplier(100)).toBe(2.5);
  });
});

describe("geo-gated legal consent & GPC", () => {
  it("allows cookies and ad dispatch outside EU when no GPC is sent", () => {
    const req = withCf(new Request("https://links.test/s"), { country: "US", isEUCountry: "0" });
    expect(resolveConsent(req)).toEqual({
      isEu: false,
      gpc: false,
      cookieValue: null,
      hasExplicitChoice: false,
      allowPersistentCookies: true,
      allowAdDispatch: true,
      metaLdu: false
    });
  });

  it("enforces Meta LDU and disables ad dispatch and cookies on Sec-GPC: 1", () => {
    const req = new Request("https://links.test/s", { headers: { "sec-gpc": "1" } });
    const consent = resolveConsent(req);
    expect(consent.gpc).toBe(true);
    expect(consent.metaLdu).toBe(true);
    expect(consent.allowAdDispatch).toBe(false);
    expect(consent.allowPersistentCookies).toBe(false);
    expect(getMetaCookiesToSet(req)).toEqual([]);
  });

  it("gates EU visitors until explicit _dg_consent=granted cookie is present", async () => {
    const euAnon = withCf(
      new Request("https://links.test/s", { headers: { "cf-connecting-ip": "198.51.100.7", "user-agent": "Mozilla/5.0" } }),
      { country: "FR", isEUCountry: "1" }
    );
    const anonConsent = resolveConsent(euAnon);
    expect(anonConsent.isEu).toBe(true);
    expect(anonConsent.allowPersistentCookies).toBe(false);
    expect(anonConsent.allowAdDispatch).toBe(false);
    expect(anonConsent.metaLdu).toBe(true);
    expect(getMetaCookiesToSet(euAnon)).toEqual([]);

    // Daily-salted hash rotates by day
    const day1 = await dailyAnonymousVisitorHash(euAnon, "2027-01-01");
    const day2 = await dailyAnonymousVisitorHash(euAnon, "2027-01-02");
    expect(day1).toHaveLength(64);
    expect(day1).not.toBe(day2);

    // Once granted, full first-party attribution unlocks
    const euGranted = withCf(
      new Request("https://links.test/s", { headers: { cookie: "_dg_consent=granted" } }),
      { country: "FR", isEUCountry: "1" }
    );
    const grantedConsent = resolveConsent(euGranted);
    expect(grantedConsent.allowPersistentCookies).toBe(true);
    expect(grantedConsent.allowAdDispatch).toBe(true);
    expect(grantedConsent.metaLdu).toBe(false);
    expect(getMetaCookiesToSet(euGranted).some((c) => c.name === "_dg_vid")).toBe(true);
  });
});

describe("multi-DSP deep links and geo routing", () => {
  const iosUa = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Instagram 352.0";
  const androidUa = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/129.0 Mobile Safari/537.36 Instagram 352.0";

  it("builds native iOS URIs and Android intent:// WebView-escape URLs for all 6 DSPs", () => {
    // Spotify
    expect(resolveDeepLink("spotify", "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT", iosUa).appUri).toBe(
      "spotify:track:4cOdK2wGLETKBW3PvgPWqT"
    );
    expect(resolveDeepLink("spotify", "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT", androidUa).appUri).toContain(
      "intent://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT#Intent;scheme=https;package=com.spotify.music;"
    );

    // Apple Music
    expect(resolveDeepLink("apple", "https://music.apple.com/us/album/song/123?i=456", iosUa).appUri).toBe(
      "music://music.apple.com/us/album/song/123?i=456"
    );
    expect(resolveDeepLink("apple", "https://music.apple.com/us/album/song/123?i=456", androidUa).appUri).toContain(
      "package=com.apple.android.music"
    );

    // YouTube Music
    expect(resolveDeepLink("youtube", "https://music.youtube.com/watch?v=dQw4w9WgXcQ", iosUa).appUri).toBe(
      "vnd.youtube://music.youtube.com/watch?v=dQw4w9WgXcQ"
    );
    expect(resolveDeepLink("youtube", "https://music.youtube.com/watch?v=dQw4w9WgXcQ", androidUa).appUri).toContain(
      "package=com.google.android.apps.youtube.music"
    );

    // TIDAL
    expect(resolveDeepLink("tidal", "https://tidal.com/browse/track/12345678", iosUa).appUri).toBe("tidal://track/12345678");
    expect(resolveDeepLink("tidal", "https://tidal.com/browse/track/12345678", androidUa).appUri).toContain(
      "package=com.aspiro.tidal"
    );

    // Deezer
    expect(resolveDeepLink("deezer", "https://www.deezer.com/fr/track/987654321", iosUa).appUri).toBe(
      "deezer://www.deezer.com/track/987654321"
    );
    expect(resolveDeepLink("deezer", "https://www.deezer.com/fr/track/987654321", androidUa).appUri).toContain(
      "package=deezer.android.app"
    );

    // SoundCloud
    expect(resolveDeepLink("soundcloud", "https://soundcloud.com/derpcat/night-drive", iosUa).appUri).toBe(
      "soundcloud://derpcat/night-drive"
    );
    expect(resolveDeepLink("soundcloud", "https://soundcloud.com/derpcat/night-drive", androidUa).appUri).toContain(
      "package=com.soundcloud.android"
    );
  });

  it("applies country-specific preferredPlatform and urlOverrides safely", () => {
    const link = sampleLink({
      geo_routing_json: JSON.stringify([
        {
          country: "FR",
          preferredPlatform: "deezer",
          urlOverrides: { deezer: "https://www.deezer.com/fr/track/111222333" }
        },
        {
          country: "JP",
          preferredPlatform: "apple",
          urlOverrides: { apple: "https://music.apple.com/jp/album/night-drive/123456" }
        }
      ])
    });

    const fr = applyGeoRouting(link, "fr");
    expect(fr.preferredPlatform).toBe("deezer");
    expect(fr.destinations.find((d) => d.platform === "deezer")?.url).toBe("https://www.deezer.com/fr/track/111222333");

    const us = applyGeoRouting(link, "US");
    expect(us.preferredPlatform).toBeUndefined();
    expect(us.destinations.find((d) => d.platform === "deezer")?.url).toBe("https://www.deezer.com/us/track/987654321");

    // Malformed JSON never throws
    const broken = applyGeoRouting(sampleLink({ geo_routing_json: "{not-json" }), "FR");
    expect(broken.destinations).toHaveLength(3);
  });
});

describe("multi-network click IDs, 365d visitor cookie, Meta LDU, TikTok & GA4 CAPI", () => {
  it("captures ttclid, gclid, wbraid, gbraid, sccid/ScCid, rdt_cid, and _ttp cookie + 365d httpOnly _dg_vid", () => {
    const tiktokReq = new Request("https://links.test/s?ttclid=tt_abc123", {
      headers: { cookie: "_ttp=ttp_cookie_val" }
    });
    const ttAttr = trackingAttribution(tiktokReq);
    expect(ttAttr.ttclid).toBe("tt_abc123");
    expect(ttAttr.ttp).toBe("ttp_cookie_val");
    expect(detectClickNetwork(ttAttr)).toEqual({ network: "tiktok", clickId: "tt_abc123" });

    const googleAttr = trackingAttribution(new Request("https://links.test/s?gclid=gc_1&wbraid=wb_2&gbraid=gb_3"));
    expect(googleAttr).toMatchObject({ gclid: "gc_1", wbraid: "wb_2", gbraid: "gb_3" });
    expect(detectClickNetwork(googleAttr)).toEqual({ network: "google", clickId: "gc_1" });

    const snapAttr = trackingAttribution(new Request("https://links.test/s?ScCid=sc_999"));
    expect(snapAttr.sccid).toBe("sc_999");
    expect(detectClickNetwork(snapAttr)).toEqual({ network: "snap", clickId: "sc_999" });

    const redditAttr = trackingAttribution(new Request("https://links.test/s?rdt_cid=rdt_777"));
    expect(redditAttr.rdtCid).toBe("rdt_777");
    expect(detectClickNetwork(redditAttr)).toEqual({ network: "reddit", clickId: "rdt_777" });

    const cookies = getMetaCookiesToSet(new Request("https://links.test/s"));
    const vid = cookies.find((c) => c.name === "_dg_vid");
    expect(vid?.maxAge).toBe(VISITOR_COOKIE_MAX_AGE);
    expect(vid?.maxAge).toBe(31536000);
    expect(vid?.httpOnly).toBe(true);
  });

  it("attaches Meta LDU options in buildMetaPayload and skips datacenter traffic in queueMetaEvent", async () => {
    const baseEvent: QueuedMetaEvent = {
      eventName: "ViewContent",
      eventId: "evt_ldu_1",
      eventTime: 1770000000,
      actionSource: "website",
      eventSourceUrl: "https://links.test/night-drive",
      linkId: "lnk_conv",
      slug: "test-release",
      trackTitle: "Night Drive",
      artistName: "Derpcat",
      platform: "spotify",
      metaLdu: true,
      intentScore: 88
    };
    const metaPayload = buildMetaPayload(baseEvent);
    expect(metaPayload.data_processing_options).toEqual(["LDU"]);
    expect(metaPayload.data_processing_options_country).toBe(0);
    expect(metaPayload.data_processing_options_state).toBe(0);
    expect((metaPayload.custom_data as Record<string, unknown>).intent_score).toBe(88);

    // Datacenter traffic must be suppressed from ad network queue
    const sent: ConversionQueueMessage[] = [];
    const env = {
      CONVERSION_EVENTS: { send: vi.fn(async (msg: ConversionQueueMessage) => sent.push(msg)) }
    } as unknown as RuntimeEnv;
    const dcReq = withCf(
      new Request("https://links.test/out/test-release/spotify", { headers: { "user-agent": "Mozilla/5.0" } }),
      { asn: 16509, asOrganization: "Amazon.com, Inc." }
    );
    await queueMetaEvent(env, dcReq, sampleLink(), {
      kind: "click",
      eventName: "ViewContent",
      eventId: "evt_dc_blocked",
      platform: "spotify"
    });
    expect(sent).toHaveLength(0);
  });

  it("dispatches TikTok Events API v1.3 and GA4 MP and logs to capi_log, no-oping when unconfigured", async () => {
    const { db, raw } = createSqliteD1();
    const event: QueuedMetaEvent = {
      eventName: "ViewContent",
      eventId: "evt_multi_1",
      eventTime: 1770000000,
      actionSource: "website",
      eventSourceUrl: "https://links.test/test-release",
      externalId: "a".repeat(64),
      ttp: "ttp_1",
      attribution: { ttclid: "tt_1", gclid: "gc_1", utmSource: "tiktok" },
      linkId: "lnk_conv",
      slug: "test-release",
      isrc: "USRC17607839",
      trackTitle: "Night Drive",
      artistName: "Derpcat",
      platform: "spotify",
      value: 2.0,
      currency: "USD",
      intentScore: 80
    };

    // Safe no-op when unconfigured
    const unconfiguredEnv = { DB: db } as unknown as RuntimeEnv;
    expect((await dispatchTikTokEvent(unconfiguredEnv, event)).status).toBe("skipped");
    expect((await dispatchGa4Event(unconfiguredEnv, event)).status).toBe("skipped");

    const fetchCalls: Array<{ url: string; body: any }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        fetchCalls.push({ url, body: JSON.parse(String(init.body)) });
        return new Response("{}", { status: 200 });
      })
    );

    const configuredEnv = {
      DB: db,
      TIKTOK_PIXEL_ID: "TT_PIX_123",
      TIKTOK_ACCESS_TOKEN: "tt_secret",
      GA4_MEASUREMENT_ID: "G-TEST1234",
      GA4_API_SECRET: "ga_secret"
    } as unknown as RuntimeEnv;

    const ttRes = await dispatchTikTokEvent(configuredEnv, event, "click:queue");
    const gaRes = await dispatchGa4Event(configuredEnv, event, "click:queue");
    expect(ttRes.status).toBe("sent");
    expect(gaRes.status).toBe("sent");
    expect(fetchCalls).toHaveLength(2);
    expect(fetchCalls[0].url).toBe("https://business-api.tiktok.com/open_api/v1.3/event/track/");
    expect(fetchCalls[0].body.data[0].user.ttclid).toBe("tt_1");
    expect(fetchCalls[1].url).toContain("https://www.google-analytics.com/mp/collect?");
    expect(fetchCalls[1].body.events[0].name).toBe("stream_click");

    const networks = (
      raw.prepare("SELECT network, status FROM capi_log ORDER BY network").all() as Array<{
        network: string;
        status: string;
      }>
    );
    expect(networks).toEqual([
      { network: "google", status: "sent" },
      { network: "tiktok", status: "sent" }
    ]);
  });
});

describe("rollups, superfan graph, and POST /api/engage beacon", () => {
  it("persists enriched telemetry, updates rollups & superfan graph, and enriches via /api/engage", async () => {
    const { db, raw } = createSqliteD1();
    const sent: ConversionQueueMessage[] = [];
    const env = {
      DB: db,
      LINK_CACHE: createMemoryKv(),
      CONVERSION_EVENTS: { send: async (msg: ConversionQueueMessage) => sent.push(msg) }
    } as unknown as RuntimeEnv;
    Object.assign(mockWorkerEnv, env);

    const track = await upsertTrackFromImport(env, {
      provider: "spotify",
      sourceUrl: "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT",
      isrc: "USRC17607839",
      title: "Night Drive",
      artistName: "Derpcat",
      destinations: { spotify: "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT" }
    });
    const link = await createLink(env, {
      linkName: "Night Drive",
      slug: "night-drive",
      trackId: track.id,
      mode: "live",
      destinations: { spotify: "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT" }
    });

    const eid = `click_${link.id}_spotify_engage01`;
    const clickReq = withCf(
      new Request(
        `https://links.test/out/night-drive/spotify?eid=${eid}&sr=390x844&tz=America%2FNew_York&dwell=4200&ttclid=tt_xyz`,
        {
          headers: {
            "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Instagram 352.0",
            cookie: "_dg_vid=dg.1.superfan1"
          }
        }
      ),
      {
        country: "US",
        region: "New York",
        city: "New York",
        metroCode: "501",
        latitude: "40.7128",
        longitude: "-74.0060",
        clientTcpRtt: 14,
        timezone: "America/New_York",
        asn: 7922,
        asOrganization: "Comcast"
      }
    );

    const res = await recordMetricEvent(env, {
      linkId: link.id,
      kind: "click",
      platform: "spotify",
      request: clickReq,
      eventId: eid,
      qualified: true
    });
    expect(res.inserted).toBe(true);

    const met = raw.prepare("SELECT * FROM metric_events WHERE event_id = ?").get(eid) as Record<string, unknown>;
    expect(met.metro_code).toBe("501");
    expect(met.latitude).toBeCloseTo(40.7128);
    expect(met.tcp_rtt).toBe(14);
    expect(met.click_network).toBe("tiktok");
    expect(String(met.click_id_hash)).toHaveLength(64);
    expect(met.in_app_browser).toBe(1);
    expect(met.traffic_quality).toBe("clean");

    // Send /api/engage audio_10s + handoff app_opened
    const pending: Promise<unknown>[] = [];
    const engageAudioRes = await handleEngage({
      request: new Request("https://links.test/api/engage", {
        method: "POST",
        headers: {
          origin: "https://links.test",
          "content-type": "application/json",
          "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Instagram 352.0"
        },
        body: JSON.stringify({
          slug: "night-drive",
          eid,
          kind: "audio_10s",
          dwellMs: 14_000,
          audioMs: 11_500,
          clientTz: "America/New_York",
          platform: "spotify"
        })
      }),
      locals: { runtime: { env }, cfContext: { waitUntil: (p: Promise<unknown>) => pending.push(p) } }
    } as never);
    expect(engageAudioRes.status).toBe(204);
    await Promise.all(pending);

    const pendingHandoff: Promise<unknown>[] = [];
    const engageHandoffRes = await handleEngage({
      request: new Request("https://links.test/api/engage", {
        method: "POST",
        headers: {
          origin: "https://links.test",
          "content-type": "application/json",
          "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Instagram 352.0"
        },
        body: JSON.stringify({
          slug: "night-drive",
          eid,
          kind: "handoff",
          handoffStatus: "app_opened",
          dwellMs: 15_500,
          audioMs: 11_500,
          clientTz: "America/New_York",
          platform: "spotify"
        })
      }),
      locals: { runtime: { env }, cfContext: { waitUntil: (p: Promise<unknown>) => pendingHandoff.push(p) } }
    } as never);
    expect(engageHandoffRes.status).toBe(204);
    await Promise.all(pendingHandoff);

    const updated = raw.prepare("SELECT dwell_ms, audio_ms, audio_played, handoff_status, intent_score FROM metric_events WHERE event_id = ?").get(eid) as Record<string, unknown>;
    expect(updated.dwell_ms).toBe(15500);
    expect(updated.audio_ms).toBe(11500);
    expect(updated.audio_played).toBe(1);
    expect(updated.handoff_status).toBe("app_opened");
    expect(Number(updated.intent_score)).toBeGreaterThanOrEqual(90);

    const hourly = raw.prepare("SELECT clicks, audio_plays, app_handoffs, intent_sum FROM rollup_hourly WHERE link_id = ?").get(link.id) as Record<string, number>;
    expect(hourly.clicks).toBe(1);
    expect(hourly.audio_plays).toBe(1);
    expect(hourly.app_handoffs).toBe(1);
    expect(hourly.intent_sum).toBeGreaterThanOrEqual(90);

    const visitor = raw.prepare("SELECT total_clicks, total_audio_plays, preferred_dsp FROM visitors").get() as Record<string, unknown>;
    expect(visitor.total_clicks).toBe(1);
    expect(visitor.total_audio_plays).toBe(1);
    expect(visitor.preferred_dsp).toBe("spotify");

    // High-intent signals queued with value multiplier > 1
    expect(sent.some((m) => m.event.eventName === "Audio_Preview_10s")).toBe(true);
    expect(sent.some((m) => m.event.eventName === "App_Handoff_Confirmed" && (m.event.value ?? 0) > 2)).toBe(true);
  });
});

import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

const { mockWorkerEnv } = vi.hoisted(() => ({
  mockWorkerEnv: {} as Record<string, unknown>
}));

vi.mock("cloudflare:workers", () => ({
  env: mockWorkerEnv
}));

import { writeAnalyticsEnginePoint } from "../src/lib/analytics-engine";
import { createLink, listLinks, setTrackArtworkObject, updateLink, upsertTrackFromImport } from "../src/lib/db";
import type { RuntimeEnv } from "../src/lib/runtime";
import { getGa4MeasurementId, getMetaPixelId, getTikTokPixelId, setSetting } from "../src/lib/settings";
import {
  getBrowserBreakdown,
  getCatalogOverview,
  getCityConversionBreakdown,
  getConversionFunnel,
  getDeviceBreakdown,
  getGeoConversionBreakdown,
  getHourHeatmap,
  getHourlyTimeseries,
  getLinksStatsMap,
  getLinksTimeseries,
  getLinkTimeseries,
  getOsBreakdown,
  getPlatformClicks,
  getStreamAttributionSummary,
  getSuperfanStats,
  getTrafficQualityBreakdown
} from "../src/lib/stats";
import { GET as handleCatalogStats } from "../src/pages/api/admin/catalog-stats";
import { GET as handleLinkAnalytics } from "../src/pages/api/admin/links/[id]/analytics";
import { GET as handleLinkGeo } from "../src/pages/api/admin/links/[id]/geo";
import { GET as handleStatsExport } from "../src/pages/api/admin/links/stats-export";
import { GET as handleArtwork } from "../src/pages/artwork/[trackId]";

function createSqliteD1(): { db: D1Database; raw: DatabaseSync; queries: string[]; resetQueries: () => void } {
  const raw = new DatabaseSync(":memory:");
  const migrationsDir = resolve(import.meta.dirname, "../migrations");
  const files = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) {
    raw.exec(readFileSync(resolve(migrationsDir, file), "utf8"));
  }

  const queries: string[] = [];
  const makeStmt = (sql: string, bindings: unknown[] = []) => ({
    bind: (...next: unknown[]) => makeStmt(sql, next),
    first: async <T = unknown>() => {
      queries.push(sql);
      const stmt = raw.prepare(sql);
      const row = stmt.get(...(bindings as never[])) as T | undefined;
      return row ?? null;
    },
    all: async <T = unknown>() => {
      queries.push(sql);
      const stmt = raw.prepare(sql);
      const results = stmt.all(...(bindings as never[])) as T[];
      return { results, success: true, meta: {} };
    },
    run: async () => {
      queries.push(sql);
      const stmt = raw.prepare(sql);
      const res = stmt.run(...(bindings as never[]));
      return { success: true, meta: { changes: Number(res.changes) } };
    }
  });

  const db = {
    prepare: (sql: string) => makeStmt(sql),
    batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => Promise.all(stmts.map((s) => s.run()))
  } as unknown as D1Database;

  return {
    db,
    raw,
    queries,
    resetQueries: () => {
      queries.length = 0;
    }
  };
}

function createMemoryKv(): { kv: KVNamespace; store: Map<string, string> } {
  const store = new Map<string, string>();
  const kv = {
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
  return { kv, store };
}

describe("Batched listLinks N+1 elimination & new columns", () => {
  it("hydrates 15 links with multi-artist tracks, destinations, and new fields in <= 4 SQL queries", async () => {
    const { db, queries, resetQueries } = createSqliteD1();
    const { kv } = createMemoryKv();
    const env = { DB: db, LINK_CACHE: kv } as unknown as RuntimeEnv;

    // Empty table takes only 1 query
    resetQueries();
    expect(await listLinks(env)).toEqual([]);
    expect(queries.length).toBe(1);

    const createdIds: string[] = [];
    for (let i = 0; i < 15; i += 1) {
      const track = await upsertTrackFromImport(env, {
        provider: "spotify",
        sourceUrl: `https://open.spotify.com/track/batch${i}`,
        isrc: `USLB126000${String(i).padStart(2, "0")}`,
        title: `Track ${i}`,
        artistNames: [`Artist ${i}`, `Feat ${i}`],
        destinations: {
          spotify: `https://open.spotify.com/track/batch${i}`,
          apple: `https://music.apple.com/us/album/batch${i}`
        }
      });

      const link = await createLink(env, {
        linkName: `Release ${i}`,
        slug: `release-${i}`,
        trackId: track.id,
        mode: i % 2 === 0 ? "live" : "presave",
        destinations: {
          spotify: `https://open.spotify.com/track/batch${i}`,
          apple: `https://music.apple.com/us/album/batch${i}`
        },
        previewAudioUrl: i === 0 ? "https://cdn.example.com/preview-0.mp3" : undefined,
        geoRoutingJson: i === 0 ? JSON.stringify([{ country: "JP", preferredPlatform: "apple" }]) : undefined,
        oauthPresaveEnabled: i === 0 ? true : undefined,
        spotifyTrackUri: i === 0 ? "spotify:track:batch0" : undefined
      });
      createdIds.push(link.id);
    }

    // Update link 1 to also verify updateLink writes the 4 new columns
    await updateLink(env, createdIds[1], {
      linkName: "Release 1 Updated",
      slug: "release-1",
      mode: "presave",
      destinations: { spotify: "https://open.spotify.com/track/batch1" },
      previewAudioUrl: "https://cdn.example.com/preview-1.mp3",
      geoRoutingJson: JSON.stringify([{ country: "DE", preferredPlatform: "spotify" }]),
      oauthPresaveEnabled: true,
      spotifyTrackUri: "spotify:track:batch1"
    });

    resetQueries();
    const links = await listLinks(env);

    expect(queries.length).toBeLessThanOrEqual(4);
    expect(links).toHaveLength(15);

    const link0 = links.find((l) => l.slug === "release-0")!;
    expect(link0.preview_audio_url).toBe("https://cdn.example.com/preview-0.mp3");
    expect(link0.geo_routing_json).toContain("JP");
    expect(link0.oauth_presave_enabled).toBe(true);
    expect(link0.spotify_track_uri).toBe("spotify:track:batch0");
    expect(link0.track.artist_names).toEqual(["Artist 0", "Feat 0"]);
    expect(link0.track.artist_name).toBe("Artist 0, Feat 0");
    expect(link0.destinations.map((d) => d.platform)).toEqual(["spotify", "apple"]);

    const link1 = links.find((l) => l.slug === "release-1")!;
    expect(link1.preview_audio_url).toBe("https://cdn.example.com/preview-1.mp3");
    expect(link1.oauth_presave_enabled).toBe(true);
    expect(link1.spotify_track_uri).toBe("spotify:track:batch1");

    const link2 = links.find((l) => l.slug === "release-2")!;
    expect(link2.preview_audio_url).toBeNull();
    expect(link2.geo_routing_json).toBeNull();
    expect(link2.oauth_presave_enabled).toBe(false);
    expect(link2.spotify_track_uri).toBeNull();
  });
});

describe("Batched stats map, Geo/City conversion funnel, Traffic quality, Superfans & Stream attribution", () => {
  async function seedAnalyticsFixture() {
    const { db, raw, queries, resetQueries } = createSqliteD1();
    const { kv, store } = createMemoryKv();
    const env = { DB: db, LINK_CACHE: kv } as unknown as RuntimeEnv;

    const track = await upsertTrackFromImport(env, {
      provider: "spotify",
      sourceUrl: "https://open.spotify.com/track/geo1",
      isrc: "USGEO2600001",
      title: "Neon Pulse",
      artistName: "Derpcat",
      destinations: {
        spotify: "https://open.spotify.com/track/geo1",
        apple: "https://music.apple.com/us/album/geo1"
      }
    });
    const link1 = await createLink(env, {
      linkName: "Neon Pulse",
      slug: "neon-pulse",
      trackId: track.id,
      mode: "live",
      releaseKey: "derpcat-neon-pulse",
      upc: "199000111222",
      destinations: {
        spotify: "https://open.spotify.com/track/geo1",
        apple: "https://music.apple.com/us/album/geo1"
      }
    });
    const link2 = await createLink(env, {
      linkName: "Sub Only Release",
      slug: "sub-only",
      trackId: track.id,
      mode: "presave",
      destinations: { spotify: "https://open.spotify.com/track/geo1" }
    });
    const link3 = await createLink(env, {
      linkName: "Zero Traffic Release",
      slug: "zero-traffic",
      trackId: track.id,
      mode: "live",
      destinations: { spotify: "https://open.spotify.com/track/geo1" }
    });

    const today = new Date().toISOString().slice(0, 10);
    const nowIso = new Date().toISOString();
    const hourBucket = nowIso.slice(0, 13);

    // Seed daily_metrics + subscribers
    raw
      .prepare("INSERT INTO daily_metrics (day, link_id, platform, views, clicks, presaves) VALUES (?, ?, ?, ?, ?, ?)")
      .run(today, link1.id, "", 100, 0, 0);
    raw
      .prepare("INSERT INTO daily_metrics (day, link_id, platform, views, clicks, presaves) VALUES (?, ?, ?, ?, ?, ?)")
      .run(today, link1.id, "spotify", 0, 30, 5);
    raw
      .prepare("INSERT INTO daily_metrics (day, link_id, platform, views, clicks, presaves) VALUES (?, ?, ?, ?, ?, ?)")
      .run(today, link1.id, "apple", 0, 10, 0);
    raw.prepare("INSERT INTO subscribers (id, link_id, email) VALUES (?, ?, ?)").run("sub_1", link1.id, "a@example.com");
    raw.prepare("INSERT INTO subscribers (id, link_id, email) VALUES (?, ?, ?)").run("sub_2", link2.id, "b@example.com");
    raw.prepare("INSERT INTO subscribers (id, link_id, email) VALUES (?, ?, ?)").run("sub_3", link2.id, "c@example.com");

    // Seed visitors + visitor_releases (v_super is a repeat superfan across 3 releases; v_one has 1 release)
    raw
      .prepare("INSERT INTO visitors (visitor_hash, releases_count, total_views, total_clicks, last_seen_at) VALUES (?, ?, ?, ?, ?)")
      .run("v_super", 3, 5, 4, nowIso);
    raw
      .prepare("INSERT INTO visitors (visitor_hash, releases_count, total_views, total_clicks, last_seen_at) VALUES (?, ?, ?, ?, ?)")
      .run("v_one", 1, 2, 1, nowIso);
    raw
      .prepare("INSERT INTO visitors (visitor_hash, releases_count, total_views, total_clicks, last_seen_at) VALUES (?, ?, ?, ?, ?)")
      .run("v_gb", 2, 3, 2, nowIso);
    raw
      .prepare("INSERT INTO visitor_releases (visitor_hash, link_id, first_seen_at, taps) VALUES (?, ?, ?, ?)")
      .run("v_super", link1.id, nowIso, 2);
    raw
      .prepare("INSERT INTO visitor_releases (visitor_hash, link_id, first_seen_at, taps) VALUES (?, ?, ?, ?)")
      .run("v_one", link1.id, nowIso, 1);
    raw
      .prepare("INSERT INTO visitor_releases (visitor_hash, link_id, first_seen_at, taps) VALUES (?, ?, ?, ?)")
      .run("v_gb", link1.id, nowIso, 1);

    const insertEvent = raw.prepare(`
      INSERT INTO metric_events (
        id, day, link_id, kind, platform, country, region, city, metro_code,
        latitude, longitude, visitor_hash, utm_campaign, device_type, browser_name, os_name,
        qualified, taps, dwell_ms, audio_ms, audio_played, handoff_status, intent_score,
        traffic_quality, in_app_browser, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    // US / NY / New York: 2 qualified views (1 with audio_played=1), 1 unqualified SSR bot hit, 2 qualified clicks (spotify app_opened, apple web_fallback)
    insertEvent.run("e1", today, link1.id, "view", "", "US", "New York", "New York", "501", 40.7128, -74.006, "v_super", "launch_q1", "mobile", "Instagram", "iOS", 1, 1, 4000, 12000, 1, "", 80, "clean", 1, nowIso);
    insertEvent.run("e2", today, link1.id, "view", "", "US", "New York", "New York", "501", 40.7128, -74.006, "v_one", "launch_q1", "desktop", "Chrome", "macOS", 1, 1, 2000, 0, 0, "", 40, "clean", 0, nowIso);
    // Unqualified crawler view in US — counts in landingHits, excluded from verifiedViews & geo conversion views
    insertEvent.run("e3", today, link1.id, "view", "", "US", "New York", "New York", "501", 40.7128, -74.006, "", "launch_q1", "desktop", "Chrome", "Linux", 0, 1, 0, 0, 0, "", 0, "datacenter", 0, nowIso);
    // Qualified clicks in US/NY
    insertEvent.run("e4", today, link1.id, "click", "spotify", "US", "New York", "New York", "501", 40.7128, -74.006, "v_super", "launch_q1", "mobile", "Instagram", "iOS", 1, 2, 0, 0, 0, "app_opened", 90, "clean", 1, nowIso);
    insertEvent.run("e5", today, link1.id, "click", "spotify", "US", "New York", "New York", "501", 40.7128, -74.006, "v_one", "launch_q1", "desktop", "Chrome", "macOS", 1, 1, 0, 0, 0, "web_fallback", 60, "tz_mismatch", 0, nowIso);
    // Qualified presave in US/CA/Los Angeles
    insertEvent.run("e6", today, link1.id, "presave", "apple", "US", "California", "Los Angeles", "803", 34.0522, -118.2437, "v_super", "retarget", "mobile", "Safari", "iOS", 1, 1, 0, 0, 0, "app_opened", 100, "gpc_limited", 0, nowIso);

    // GB / England / London: 1 qualified view, 1 qualified apple click with app_opened, eu_anon traffic quality
    insertEvent.run("e7", today, link1.id, "view", "", "GB", "England", "London", "", 51.5074, -0.1278, "v_gb", "uk_push", "mobile", "TikTok", "iOS", 1, 1, 6000, 15000, 1, "", 70, "eu_anon", 1, nowIso);
    insertEvent.run("e8", today, link1.id, "click", "apple", "GB", "England", "London", "", 51.5074, -0.1278, "v_gb", "uk_push", "mobile", "TikTok", "iOS", 1, 1, 0, 0, 0, "app_opened", 80, "eu_anon", 1, nowIso);

    // Seed dsp_stream_reports matching track ISRC
    raw
      .prepare(
        `INSERT INTO dsp_stream_reports (id, day, isrc, upc, release_key, country, city, platform, streams, saves, listeners, estimated_revenue_usd)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run("dsp_1", today, "USGEO2600001", "199000111222", "derpcat-neon-pulse", "US", "New York", "spotify", 1200, 150, 400, 4.8);
    raw
      .prepare(
        `INSERT INTO dsp_stream_reports (id, day, isrc, upc, release_key, country, city, platform, streams, saves, listeners, estimated_revenue_usd)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run("dsp_2", today, "USGEO2600001", "199000111222", "derpcat-neon-pulse", "GB", "London", "apple", 300, 40, 100, 2.4);

    return { env, db, raw, kv, store, queries, resetQueries, link1, link2, link3, today, hourBucket };
  }

  it("batches getLinksStatsMap and getLinksTimeseries into 1 SQL query each", async () => {
    const { env, queries, resetQueries, link1, link2, link3 } = await seedAnalyticsFixture();

    resetQueries();
    const statsMap = await getLinksStatsMap(env, [link1.id, link2.id, link3.id]);
    expect(queries.length).toBe(1);

    expect(statsMap.get(link1.id)).toEqual({
      views: 100,
      clicks: 40,
      presaves: 5,
      ctr: 0.4,
      subscriberCount: 1
    });
    expect(statsMap.get(link2.id)).toEqual({
      views: 0,
      clicks: 0,
      presaves: 0,
      ctr: 0,
      subscriberCount: 2
    });
    expect(statsMap.get(link3.id)).toEqual({
      views: 0,
      clicks: 0,
      presaves: 0,
      ctr: 0,
      subscriberCount: 0
    });

    resetQueries();
    const seriesMap = await getLinksTimeseries(env, [link1.id, link2.id, link3.id], 7);
    expect(queries.length).toBe(1);
    expect(seriesMap.get(link1.id)).toHaveLength(7);
    expect(seriesMap.get(link1.id)!.at(-1)).toMatchObject({ views: 100, clicks: 40, presaves: 5 });
    expect(seriesMap.get(link3.id)!.every((p) => p.views === 0 && p.clicks === 0)).toBe(true);
  });

  it("computes accurate geo/city conversion funnels, cross-filters, quality, superfans, stream attribution, and catalog overview", async () => {
    const { env, raw, link1, hourBucket } = await seedAnalyticsFixture();

    const countries = await getGeoConversionBreakdown(env, link1.id, 30);
    expect(countries).toHaveLength(2);
    const us = countries.find((c) => c.country === "US")!;
    expect(us).toMatchObject({
      country: "US",
      views: 2,
      uniqueVisitors: 2,
      clicks: 3, // 2 clicks + 1 presave
      presaves: 1,
      ctr: 1.5,
      audioPlays: 1,
      audioPlayRate: 0.5,
      appHandoffs: 2,
      topPlatform: "spotify",
      repeatFans: 1
    });
    expect(us.handoffRate).toBeCloseTo(2 / 3);
    expect(us.avgIntentScore).toBeCloseTo((80 + 40 + 90 + 60 + 100) / 5);

    const gb = countries.find((c) => c.country === "GB")!;
    expect(gb).toMatchObject({
      country: "GB",
      views: 1,
      clicks: 1,
      ctr: 1,
      audioPlays: 1,
      audioPlayRate: 1,
      appHandoffs: 1,
      handoffRate: 1,
      topPlatform: "apple",
      repeatFans: 1
    });

    // City breakdown filtered to US
    const usCities = await getCityConversionBreakdown(env, link1.id, 30, "US");
    expect(usCities.map((c) => c.city)).toEqual(["New York", "Los Angeles"]);
    expect(usCities[0]).toMatchObject({
      country: "US",
      region: "New York",
      city: "New York",
      metroCode: "501",
      views: 2,
      clicks: 2,
      ctr: 1,
      topPlatform: "spotify"
    });

    // Conversion funnel (unfiltered vs filtered by country=GB)
    const funnel = await getConversionFunnel(env, link1.id, 30);
    expect(funnel).toMatchObject({
      landingHits: 4, // 3 qualified + 1 unqualified datacenter view
      verifiedViews: 3,
      audioPlays: 2,
      qualifiedTaps: 4,
      appHandoffs: 3,
      presaves: 1
    });
    expect(funnel.avgDwellMs).toBeCloseTo((4000 + 2000 + 6000) / 3);
    expect(funnel.repeatFanRate).toBeCloseTo(2 / 3);

    const gbFunnel = await getConversionFunnel(env, link1.id, 30, { country: "GB" });
    expect(gbFunnel).toMatchObject({
      landingHits: 1,
      verifiedViews: 1,
      audioPlays: 1,
      qualifiedTaps: 1,
      appHandoffs: 1,
      repeatFanRate: 1
    });

    // Traffic quality breakdown
    const quality = await getTrafficQualityBreakdown(env, link1.id, 30);
    expect(quality).toMatchObject({
      clean: 3,
      datacenter: 1,
      tzMismatch: 1,
      gpcLimited: 1,
      euAnon: 2,
      total: 8,
      inAppBrowserCount: 4
    });
    expect(quality.inAppBrowserShare).toBeCloseTo(0.5);

    // Superfan stats
    const superfans = await getSuperfanStats(env, link1.id, 30);
    expect(superfans.totalVisitors).toBe(3);
    expect(superfans.repeatVisitors).toBe(2);
    expect(superfans.repeatRate).toBeCloseTo(2 / 3);
    expect(superfans.avgReleasesTouched).toBeCloseTo((3 + 1 + 2) / 3);

    // Stream attribution join (DSP stream reports x Linkbeam qualified clicks)
    const attribution = await getStreamAttributionSummary(env, link1, 30);
    expect(attribution.totalStreams).toBe(1500);
    expect(attribution.totalSaves).toBe(190);
    expect(attribution.totalListeners).toBe(500);
    expect(attribution.totalRevenueUsd).toBeCloseTo(7.2);
    expect(attribution.streamThroughRate).toBeCloseTo(1500 / 4);
    expect(attribution.revenuePerClick).toBeCloseTo(7.2 / 4);
    expect(attribution.byCountry).toHaveLength(2);
    expect(attribution.byCountry[0]).toMatchObject({ country: "US", clicks: 3, streams: 1200, saves: 150 });
    expect(attribution.byCountry[0].rpc).toBeCloseTo(4.8 / 3);
    expect(attribution.byCountry[1]).toMatchObject({ country: "GB", clicks: 1, streams: 300, saves: 40 });
    expect(attribution.byCountry[1].rpc).toBeCloseTo(2.4);

    // Cross-filtered existing widgets
    const gbSeries = await getLinkTimeseries(env, link1.id, 7, { country: "GB" });
    expect(gbSeries.at(-1)).toMatchObject({ views: 1, clicks: 1 });
    expect(await getPlatformClicks(env, link1.id, { country: "GB" }, 30)).toEqual([{ platform: "apple", clicks: 1 }]);
    expect(await getDeviceBreakdown(env, link1.id, 30, { country: "GB" })).toEqual([{ label: "mobile", count: 2, share: 1 }]);
    expect(await getBrowserBreakdown(env, link1.id, 30, { country: "GB" })).toEqual([{ label: "TikTok", count: 2, share: 1 }]);
    expect(await getOsBreakdown(env, link1.id, 30, { country: "GB" })).toEqual([{ label: "iOS", count: 2, share: 1 }]);
    expect((await getHourHeatmap(env, link1.id, 30, { country: "GB" })).total).toBe(1);

    // Hourly timeseries falls back to metric_events when rollup_hourly is empty, then prefers rollup_hourly when populated
    const hourlyFallback = await getHourlyTimeseries(env, link1.id, 24);
    expect(hourlyFallback.at(-1)).toMatchObject({ day: hourBucket, views: 3, clicks: 4, presaves: 1 });

    raw
      .prepare("INSERT INTO rollup_hourly (link_id, hour_bucket, views, clicks, presaves) VALUES (?, ?, ?, ?, ?)")
      .run(link1.id, hourBucket, 99, 44, 7);
    const hourlyRollup = await getHourlyTimeseries(env, link1.id, 24);
    expect(hourlyRollup.at(-1)).toMatchObject({ day: hourBucket, views: 99, clicks: 44, presaves: 7 });

    // Filtered hourly bypasses rollup_hourly and uses metric_events
    const hourlyFiltered = await getHourlyTimeseries(env, link1.id, 24, { country: "GB" });
    expect(hourlyFiltered.at(-1)).toMatchObject({ day: hourBucket, views: 1, clicks: 1, presaves: 0 });

    // Catalog overview
    const overview = await getCatalogOverview(env, 30);
    expect(overview).toMatchObject({
      totalViews: 3,
      totalClicks: 4,
      totalPresaves: 1,
      totalAudioPlays: 2,
      totalAppHandoffs: 3
    });
    expect(overview.globalCtr).toBeCloseTo(4 / 3);
    expect(overview.topCountries[0].country).toBe("US");
    expect(overview.topPlatforms).toHaveLength(2);
  });

  it("serves admin JSON API routes including KV SWR cache for Meta data and optional geo export", async () => {
    const { env, kv, store, link1 } = await seedAnalyticsFixture();
    // Pre-seed stale Meta quality & insights in KV SWR cache to verify instant <20ms hit + background refresh
    const staleTimestamp = Date.now() - 10 * 60 * 1000;
    store.set(
      "swr:meta-quality:px_123",
      JSON.stringify({
        fetchedAt: staleTimestamp,
        value: { fetchedAt: "2026-01-01T00:00:00Z", events: [{ eventName: "ViewContent", emqScore: 8.6, matchKeyFeedback: [], diagnostics: [] }] }
      })
    );
    store.set(
      "swr:meta-insights:act_999:7:viewcontent",
      JSON.stringify({
        fetchedAt: staleTimestamp,
        value: { fetchedAt: "2026-01-01T00:00:00Z", currency: "USD", campaigns: [{ campaignId: "123456", campaignName: "Launch", spend: 50, impressions: 1000, clicks: 100, metaResults: 25, costPerResult: 2 }] }
      })
    );

    const apiEnv = {
      ...env,
      LINKBEAM_API_TOKEN: "test-secret",
      META_PIXEL_ID: "px_123",
      META_AD_ACCOUNT_ID: "act_999",
      META_ACCESS_TOKEN: "tok_abc"
    } as unknown as RuntimeEnv;
    Object.assign(mockWorkerEnv, apiEnv);

    // 1. Missing link ID returns 404 on link analytics & geo endpoints
    const authHeaders = { authorization: "Bearer test-secret" };
    const missingAnalytics = await handleLinkAnalytics({
      params: { id: "lnk_missing" },
      request: new Request("https://links.example.com/api/admin/links/lnk_missing/analytics", { headers: authHeaders }),
      url: new URL("https://links.example.com/api/admin/links/lnk_missing/analytics"),
      locals: { runtime: { env: apiEnv } }
    } as never);
    expect(missingAnalytics.status).toBe(404);

    const missingGeo = await handleLinkGeo({
      params: { id: "lnk_missing" },
      request: new Request("https://links.example.com/api/admin/links/lnk_missing/geo", { headers: authHeaders }),
      url: new URL("https://links.example.com/api/admin/links/lnk_missing/geo"),
      locals: { runtime: { env: apiEnv } }
    } as never);
    expect(missingGeo.status).toBe(404);

    // 2. GET /api/admin/catalog-stats?days=30
    const catalogRes = await handleCatalogStats({
      request: new Request("https://links.example.com/api/admin/catalog-stats?days=30", { headers: authHeaders }),
      url: new URL("https://links.example.com/api/admin/catalog-stats?days=30"),
      locals: { runtime: { env: apiEnv } }
    } as never);
    expect(catalogRes.status).toBe(200);
    const catalogBody = await catalogRes.json() as any;
    expect(catalogBody.days).toBe(30);
    expect(catalogBody.overview.totalClicks).toBe(4);
    expect(catalogBody.linksStats[link1.id]).toMatchObject({ views: 100, clicks: 40, subscriberCount: 1 });

    // 3. GET /api/admin/links/[id]/analytics (with SWR stale refresh scheduled via waitUntil)
    const deferred: Promise<unknown>[] = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ data: [], web: [] }), { status: 200, headers: { "content-type": "application/json" } })
    );
    const analyticsUrl = new URL(`https://links.example.com/api/admin/links/${link1.id}/analytics?days=7&country=US`);
    const analyticsRes = await handleLinkAnalytics({
      params: { id: link1.id },
      request: new Request(analyticsUrl.toString(), { headers: authHeaders }),
      url: analyticsUrl,
      locals: {
        runtime: { env: apiEnv },
        cfContext: { waitUntil: (p: Promise<unknown>) => deferred.push(p) }
      }
    } as never);
    expect(analyticsRes.status).toBe(200);
    const analyticsBody = await analyticsRes.json() as any;
    expect(analyticsBody.linkId).toBe(link1.id);
    expect(analyticsBody.rangeLabel).toBe("Last 7 days");
    expect(analyticsBody.funnel.pageViews).toBe(2);
    expect(analyticsBody.conversionFunnel.verifiedViews).toBe(2);
    expect(analyticsBody.countries).toHaveLength(1);
    expect(analyticsBody.countries[0].country).toBe("US");
    expect(analyticsBody.cities.map((c: any) => c.city)).toEqual(["New York", "Los Angeles"]);
    expect(analyticsBody.trafficQuality.total).toBe(6);
    expect(analyticsBody.superfans.repeatVisitors).toBe(2);
    expect(analyticsBody.streamAttribution.totalStreams).toBe(1500);
    // Served stale cached Meta values immediately without blocking on fetch
    expect(analyticsBody.metaDelivery.quality.events[0].emqScore).toBe(8.6);
    expect(analyticsBody.metaCampaigns.insights.campaigns[0].spend).toBe(50);
    expect(deferred.length).toBeGreaterThanOrEqual(2);
    await Promise.all(deferred);
    fetchSpy.mockRestore();

    // 4. GET /api/admin/links/[id]/geo?days=30&country=US
    const geoUrl = new URL(`https://links.example.com/api/admin/links/${link1.id}/geo?days=30&country=US`);
    const geoRes = await handleLinkGeo({
      params: { id: link1.id },
      request: new Request(geoUrl.toString(), { headers: authHeaders }),
      url: geoUrl,
      locals: { runtime: { env: apiEnv } }
    } as never);
    expect(geoRes.status).toBe(200);
    const geoBody = await geoRes.json() as any;
    expect(geoBody.countries).toHaveLength(2);
    expect(geoBody.regions.map((r: any) => r.region)).toEqual(["New York", "California"]);
    expect(geoBody.cities.map((c: any) => c.city)).toEqual(["New York", "Los Angeles"]);

    // 5. GET /api/admin/links/stats-export (default backward compatible + ?geo=1)
    const defaultExportUrl = new URL("https://links.example.com/api/admin/links/stats-export?days=30");
    const defaultExportRes = await handleStatsExport({
      request: new Request(defaultExportUrl.toString(), { headers: authHeaders }),
      url: defaultExportUrl,
      locals: { runtime: { env: apiEnv } }
    } as never);
    const defaultExportBody = await defaultExportRes.json() as any;
    expect(defaultExportBody.days).toBe(30);
    expect(defaultExportBody.rows.length).toBeGreaterThan(0);
    expect(defaultExportBody.byCountry).toBeUndefined();

    const geoExportUrl = new URL("https://links.example.com/api/admin/links/stats-export?days=30&geo=1");
    const geoExportRes = await handleStatsExport({
      request: new Request(geoExportUrl.toString(), { headers: authHeaders }),
      url: geoExportUrl,
      locals: { runtime: { env: apiEnv } }
    } as never);
    const geoExportBody = await geoExportRes.json() as any;
    expect(geoExportBody.byCountry).toBeDefined();
    expect(geoExportBody.byCountry.some((r: any) => r.country === "US" && r.platform === "spotify")).toBe(true);
    expect(kv).toBeDefined();
  });
});

describe("Workers Analytics Engine, KV-cached settings, and Artwork perf", () => {
  it("safely no-ops when ANALYTICS is missing and writes structured points when bound", () => {
    const emptyEnv = {} as unknown as RuntimeEnv;
    expect(() => writeAnalyticsEnginePoint(emptyEnv, { linkId: "lnk_1", kind: "view" })).not.toThrow();

    const points: unknown[] = [];
    const boundEnv = {
      ANALYTICS: {
        writeDataPoint: (point: unknown) => points.push(point)
      }
    } as unknown as RuntimeEnv;

    writeAnalyticsEnginePoint(boundEnv, {
      linkId: "lnk_1",
      kind: "click",
      platform: "spotify",
      country: "US",
      city: "New York",
      qualified: true,
      taps: 2,
      dwellMs: 3200,
      audioPlayed: true,
      intentScore: 85
    });

    expect(points).toHaveLength(1);
    expect(points[0]).toMatchObject({
      indexes: ["lnk_1"],
      blobs: expect.arrayContaining(["click", "spotify", "US", "New York"]),
      doubles: [1, 2, 3200, 0, 1, 85, 0, 0, 0, 0]
    });
  });

  it("caches pixel IDs in KV, supports TikTok + GA4 settings, and invalidates KV on setSetting", async () => {
    const { db, queries, resetQueries } = createSqliteD1();
    const { kv, store } = createMemoryKv();
    const env = { DB: db, LINK_CACHE: kv } as unknown as RuntimeEnv;

    await setSetting(env, "meta_pixel_id", "111222");
    await setSetting(env, "tiktok_pixel_id", "TT_999");
    await setSetting(env, "ga4_measurement_id", "G-ABC123");

    resetQueries();
    expect(await getMetaPixelId(env)).toBe("111222");
    expect(await getTikTokPixelId(env)).toBe("TT_999");
    expect(await getGa4MeasurementId(env)).toBe("G-ABC123");
    expect(queries.length).toBe(3);
    expect(store.has("setting:meta_pixel_id")).toBe(true);
    expect(store.has("setting:tiktok_pixel_id")).toBe(true);
    expect(store.has("setting:ga4_measurement_id")).toBe(true);

    // Fresh DB instance (simulating new Worker isolate) should hit KV with 0 D1 queries
    const { db: coldDb, queries: coldQueries } = createSqliteD1();
    const coldEnv = { DB: coldDb, LINK_CACHE: kv } as unknown as RuntimeEnv;
    expect(await getMetaPixelId(coldEnv)).toBe("111222");
    expect(await getTikTokPixelId(coldEnv)).toBe("TT_999");
    expect(await getGa4MeasurementId(coldEnv)).toBe("G-ABC123");
    expect(coldQueries.length).toBe(0);

    // setSetting invalidates both memory and KV caches
    await setSetting(env, "meta_pixel_id", "333444");
    expect(store.has("setting:meta_pixel_id")).toBe(false);
    expect(await getMetaPixelId(env)).toBe("333444");

    // Works gracefully when LINK_CACHE is omitted (minimal test env)
    const minimalEnv = { DB: db, TIKTOK_PIXEL_ID: "TT_ENV" } as unknown as RuntimeEnv;
    expect(await getTikTokPixelId(minimalEnv)).toBe("TT_999");
  });

  it("caches artwork_object_key in KV to skip D1, sets Vary: Accept, and returns 304 on If-None-Match", async () => {
    const { db, queries, resetQueries } = createSqliteD1();
    const { kv, store } = createMemoryKv();
    const r2Get = vi.fn(async () => ({
      httpEtag: '"etag-abc-123"',
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2, 3]));
          controller.close();
        }
      }),
      writeHttpMetadata(headers: Headers) {
        headers.set("content-type", "image/jpeg");
      }
    }));

    const env = {
      DB: db,
      LINK_CACHE: kv,
      ARTWORK: { get: r2Get }
    } as unknown as RuntimeEnv;
    Object.assign(mockWorkerEnv, env);

    const track = await upsertTrackFromImport(env, {
      provider: "spotify",
      sourceUrl: "https://open.spotify.com/track/art1",
      title: "Art Track",
      artistName: "Artist",
      destinations: {}
    });
    await setTrackArtworkObject(env, track.id, "artwork/art1.jpg");

    // First request: hits D1 once, populates KV, returns 200 with Vary: Accept & ETag
    resetQueries();
    const res1 = await handleArtwork({
      params: { trackId: track.id },
      request: new Request(`https://links.example.com/artwork/${track.id}?v=1`),
      locals: { runtime: { env } }
    } as never);
    expect(res1.status).toBe(200);
    expect(res1.headers.get("etag")).toBe('"etag-abc-123"');
    expect(res1.headers.get("vary")).toBe("Accept");
    expect(res1.headers.get("cache-control")).toContain("immutable");
    expect(queries.length).toBe(1);
    expect(store.get(`artwork-key:${track.id}`)).toBe("artwork/art1.jpg");

    // Second request: skips D1 completely (0 D1 queries) and returns 304 on matching If-None-Match
    resetQueries();
    const res2 = await handleArtwork({
      params: { trackId: track.id },
      request: new Request(`https://links.example.com/artwork/${track.id}?v=1`, {
        headers: { "if-none-match": 'W/"etag-abc-123"' }
      }),
      locals: { runtime: { env } }
    } as never);
    expect(res2.status).toBe(304);
    expect(res2.headers.get("etag")).toBe('"etag-abc-123"');
    expect(res2.headers.get("vary")).toBe("Accept");
    expect(queries.length).toBe(0);
  });
});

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

import { createLink, upsertTrackFromImport } from "../src/lib/db";
import type { RuntimeEnv } from "../src/lib/runtime";
import {
  getAttributionSankey,
  getCatalogOverview,
  getConversionFunnel,
  getSourceFunnelBreakdown
} from "../src/lib/stats";
import { GET as handleCatalogStats } from "../src/pages/api/admin/catalog-stats";
import { GET as handleLinkAnalytics } from "../src/pages/api/admin/links/[id]/analytics";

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
      const stmt = raw.prepare(sql);
      const row = stmt.get(...(bindings as never[])) as T | undefined;
      return row ?? null;
    },
    all: async <T = unknown>() => {
      const stmt = raw.prepare(sql);
      const results = stmt.all(...(bindings as never[])) as T[];
      return { results, success: true, meta: {} };
    },
    run: async () => {
      const stmt = raw.prepare(sql);
      const res = stmt.run(...(bindings as never[]));
      return { success: true, meta: { changes: Number(res.changes) } };
    }
  });

  const db = {
    prepare: (sql: string) => makeStmt(sql),
    batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => Promise.all(stmts.map((s) => s.run()))
  } as unknown as D1Database;

  return { db, raw };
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

interface EventSeed {
  id: string;
  linkId: string;
  day?: string;
  kind: "view" | "click" | "presave" | "subscribe";
  qualified?: number;
  platform?: string;
  country?: string;
  region?: string;
  city?: string;
  latitude?: number | null;
  longitude?: number | null;
  visitorHash?: string;
  clickNetwork?: string;
  utmSource?: string;
  utmCampaign?: string;
  campaignId?: string;
  adId?: string;
  placement?: string;
  referrer?: string;
  dwellMs?: number;
  audioMs?: number;
  audioPlayed?: number;
  handoffStatus?: string;
  intentScore?: number;
  trafficQuality?: string;
}

function insertEvent(raw: DatabaseSync, e: EventSeed): void {
  const day = e.day ?? new Date().toISOString().slice(0, 10);
  raw
    .prepare(
      `INSERT INTO metric_events (
         id, day, link_id, kind, platform, country, region, city, latitude, longitude,
         visitor_hash, qualified, click_network, utm_source, utm_campaign, campaign_id,
         ad_id, placement, referrer, dwell_ms, audio_ms, audio_played,
         handoff_status, intent_score, traffic_quality, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      e.id,
      day,
      e.linkId,
      e.kind,
      e.platform ?? "",
      e.country ?? "",
      e.region ?? "",
      e.city ?? "",
      e.latitude ?? null,
      e.longitude ?? null,
      e.visitorHash ?? "",
      e.qualified ?? 1,
      e.clickNetwork ?? "",
      e.utmSource ?? "",
      e.utmCampaign ?? "",
      e.campaignId ?? "",
      e.adId ?? "",
      e.placement ?? "",
      e.referrer ?? "",
      e.dwellMs ?? 0,
      e.audioMs ?? 0,
      e.audioPlayed ?? 0,
      e.handoffStatus ?? "",
      e.intentScore ?? 0,
      e.trafficQuality ?? "clean",
      `${day}T12:00:00.000Z`
    );
}

async function seedFixture() {
  const { db, raw } = createSqliteD1();
  const { kv, store } = createMemoryKv();
  const env = { DB: db, LINK_CACHE: kv } as unknown as RuntimeEnv;

  const track = await upsertTrackFromImport(env, {
    provider: "spotify",
    sourceUrl: "https://open.spotify.com/track/funnel1",
    isrc: "USFUN2600001",
    title: "Starlight",
    artistName: "Derpcat",
    destinations: {
      spotify: "https://open.spotify.com/track/funnel1",
      apple: "https://music.apple.com/us/album/funnel1"
    }
  });

  const link = await createLink(env, {
    linkName: "Starlight",
    slug: "starlight",
    trackId: track.id,
    mode: "live",
    releaseKey: "derpcat-starlight",
    destinations: {
      spotify: "https://open.spotify.com/track/funnel1",
      apple: "https://music.apple.com/us/album/funnel1"
    }
  });

  const today = new Date().toISOString().slice(0, 10);

  // Visitors (v1 repeat superfan, v2 single release)
  raw.prepare("INSERT INTO visitors (visitor_hash, releases_count) VALUES (?, ?)").run("v1", 3);
  raw.prepare("INSERT INTO visitors (visitor_hash, releases_count) VALUES (?, ?)").run("v2", 1);

  // Meta Ads campaign 12020999 ("Launch US"):
  // - 2 qualified views (1 with audio preview 18000ms), 1 bot-filtered view (qualified=0, datacenter)
  // - 2 qualified clicks: 1 Spotify app_opened, 1 Apple bounced
  insertEvent(raw, {
    id: "m_v1",
    linkId: link.id,
    kind: "view",
    country: "US",
    region: "New York",
    city: "New York",
    latitude: 40.7128,
    longitude: -74.006,
    visitorHash: "v1",
    clickNetwork: "meta",
    utmSource: "ig",
    utmCampaign: "Launch US",
    campaignId: "12020999",
    adId: "ad_reel_1",
    placement: "Instagram_Reels",
    dwellMs: 6000,
    audioMs: 18000,
    audioPlayed: 1,
    intentScore: 80,
    trafficQuality: "clean"
  });
  insertEvent(raw, {
    id: "m_v2",
    linkId: link.id,
    kind: "view",
    country: "US",
    region: "California",
    city: "Los Angeles",
    latitude: 34.0522,
    longitude: -118.2437,
    visitorHash: "v2",
    clickNetwork: "meta",
    utmSource: "ig",
    utmCampaign: "Launch US",
    campaignId: "12020999",
    adId: "ad_reel_1",
    placement: "Instagram_Stories",
    dwellMs: 3000,
    intentScore: 50,
    trafficQuality: "clean"
  });
  insertEvent(raw, {
    id: "m_bot",
    linkId: link.id,
    kind: "view",
    qualified: 0,
    country: "US",
    clickNetwork: "meta",
    utmCampaign: "Launch US",
    campaignId: "12020999",
    adId: "ad_reel_1",
    placement: "Instagram_Reels",
    trafficQuality: "datacenter"
  });
  insertEvent(raw, {
    id: "m_c1",
    linkId: link.id,
    kind: "click",
    platform: "spotify",
    country: "US",
    region: "New York",
    city: "New York",
    latitude: 40.7128,
    longitude: -74.006,
    visitorHash: "v1",
    clickNetwork: "meta",
    utmSource: "ig",
    utmCampaign: "Launch US",
    campaignId: "12020999",
    adId: "ad_reel_1",
    placement: "Instagram_Reels",
    audioMs: 12000,
    audioPlayed: 1,
    handoffStatus: "app_opened",
    intentScore: 95,
    trafficQuality: "clean"
  });
  insertEvent(raw, {
    id: "m_c2",
    linkId: link.id,
    kind: "click",
    platform: "apple",
    country: "US",
    region: "California",
    city: "Los Angeles",
    latitude: 34.0522,
    longitude: -118.2437,
    visitorHash: "v2",
    clickNetwork: "meta",
    utmSource: "ig",
    utmCampaign: "Launch US",
    campaignId: "12020999",
    adId: "ad_reel_1",
    placement: "Instagram_Stories",
    handoffStatus: "bounced",
    intentScore: 60,
    trafficQuality: "clean"
  });

  // TikTok Ads campaign "TikTok Spark":
  // - 1 qualified view, 1 qualified click with web_fallback
  insertEvent(raw, {
    id: "t_v1",
    linkId: link.id,
    kind: "view",
    country: "GB",
    region: "England",
    city: "London",
    latitude: 51.5072,
    longitude: -0.1276,
    visitorHash: "v1",
    clickNetwork: "tiktok",
    utmSource: "tiktok",
    utmCampaign: "TikTok Spark",
    adId: "tt_ad_9",
    placement: "For_You_Feed",
    dwellMs: 4500,
    intentScore: 70,
    trafficQuality: "clean"
  });
  insertEvent(raw, {
    id: "t_c1",
    linkId: link.id,
    kind: "click",
    platform: "spotify",
    country: "GB",
    region: "England",
    city: "London",
    latitude: 51.5072,
    longitude: -0.1276,
    visitorHash: "v1",
    clickNetwork: "tiktok",
    utmSource: "tiktok",
    utmCampaign: "TikTok Spark",
    adId: "tt_ad_9",
    placement: "For_You_Feed",
    handoffStatus: "web_fallback",
    intentScore: 85,
    trafficQuality: "clean"
  });

  // Direct traffic (no campaign -> falls back to DE Market in Sankey Col 1):
  // - 1 qualified presave on Spotify
  insertEvent(raw, {
    id: "d_p1",
    linkId: link.id,
    kind: "presave",
    platform: "spotify",
    country: "DE",
    region: "Berlin",
    city: "Berlin",
    latitude: 52.52,
    longitude: 13.405,
    visitorHash: "v2",
    intentScore: 90,
    trafficQuality: "clean"
  });

  // Custom referrer host across two URLs (should merge into "pitchfork.com")
  insertEvent(raw, {
    id: "r_v1",
    linkId: link.id,
    kind: "view",
    country: "US",
    referrer: "https://www.pitchfork.com/reviews/albums/starlight/",
    dwellMs: 5000,
    intentScore: 65,
    trafficQuality: "clean"
  });
  insertEvent(raw, {
    id: "r_c1",
    linkId: link.id,
    kind: "click",
    platform: "youtube",
    country: "US",
    referrer: "https://pitchfork.com/tracks/starlight/",
    handoffStatus: "app_opened",
    intentScore: 75,
    trafficQuality: "clean"
  });

  // Native OAuth pre-save authorizations
  raw
    .prepare(
      `INSERT INTO presave_authorizations (id, link_id, provider, provider_user_hash, account_country, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run("pa_1", link.id, "spotify", "u_hash_1", "US", "authorized", `${today}T10:00:00.000Z`);
  raw
    .prepare(
      `INSERT INTO presave_authorizations (id, link_id, provider, provider_user_hash, account_country, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run("pa_2", link.id, "spotify", "u_hash_2", "DE", "saved", `${today}T11:00:00.000Z`);

  // Closed-loop DSP stream report
  raw
    .prepare(
      `INSERT INTO dsp_stream_reports (id, day, isrc, release_key, country, platform, streams, saves, listeners, estimated_revenue_usd)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run("dsp_1", today, "USFUN2600001", "derpcat-starlight", "US", "spotify", 2400, 180, 900, 9.6);

  return { env, raw, kv, store, link };
}

describe("Enriched getConversionFunnel", () => {
  it("computes real avgAudioMs, botFilteredHits, bouncedTaps, webFallbackTaps, oauthPresaves, and confirmedStreams", async () => {
    const { env, link } = await seedFixture();

    const funnel = await getConversionFunnel(env, link.id, 30, undefined, link);
    expect(funnel).toMatchObject({
      landingHits: 5, // 4 qualified + 1 bot-filtered
      verifiedViews: 4,
      botFilteredHits: 1,
      audioPlays: 2, // m_v1 + m_c1
      qualifiedTaps: 5, // m_c1, m_c2, t_c1, d_p1, r_c1
      appHandoffs: 2, // m_c1, r_c1
      bouncedTaps: 1, // m_c2
      webFallbackTaps: 1, // t_c1
      presaves: 1, // d_p1
      oauthPresaves: 2, // pa_1 + pa_2
      confirmedStreams: 2400,
      estimatedRevenueUsd: 9.6
    });
    expect(funnel.avgAudioMs).toBeCloseTo((18000 + 12000) / 2);
    expect(funnel.avgDwellMs).toBeCloseTo((6000 + 3000 + 4500 + 5000) / 4);
    expect(funnel.repeatFanRate).toBeCloseTo(0.5); // v1 repeat, v2 single

    // Backward-compatible signature without link defaults streams to 0
    const withoutLink = await getConversionFunnel(env, link.id, 30);
    expect(withoutLink.confirmedStreams).toBe(0);
    expect(withoutLink.estimatedRevenueUsd).toBe(0);
    expect(withoutLink.oauthPresaves).toBe(2);

    // Filter by source=meta isolates Meta Ads traffic cleanly
    const metaFunnel = await getConversionFunnel(env, link.id, 30, { source: "meta" });
    expect(metaFunnel).toMatchObject({
      landingHits: 3, // 2 qualified + 1 bot-filtered
      verifiedViews: 2,
      botFilteredHits: 1,
      qualifiedTaps: 2,
      appHandoffs: 1,
      bouncedTaps: 1,
      webFallbackTaps: 0
    });

    // Filter by source=tiktok isolates TikTok traffic cleanly
    const tiktokFunnel = await getConversionFunnel(env, link.id, 30, { source: "tiktok" });
    expect(tiktokFunnel).toMatchObject({
      landingHits: 1,
      verifiedViews: 1,
      qualifiedTaps: 1,
      webFallbackTaps: 1,
      bouncedTaps: 0
    });
  });

  it("gracefully returns oauthPresaves = 0 when presave_authorizations table is absent", async () => {
    const { db, raw } = createSqliteD1();
    raw.exec("DROP TABLE presave_authorizations");
    const env = { DB: db } as unknown as RuntimeEnv;
    const funnel = await getConversionFunnel(env, "lnk_nonexistent", 7);
    expect(funnel.oauthPresaves).toBe(0);
    expect(funnel.landingHits).toBe(0);
  });
});

describe("Real 4-Column Attribution Sankey (getAttributionSankey)", () => {
  it("builds real 4-column nodes & edges across Meta/TikTok/Direct/Referrer with exact flow conservation", async () => {
    const { env, link } = await seedFixture();

    const sankey = await getAttributionSankey(env, link.id, 30);
    // 10 seeded events minus 1 bot-filtered view = 9 qualified events
    expect(sankey.totalEvents).toBe(9);

    // Verify exact flow conservation across all 4 columns
    for (const col of [0, 1, 2, 3] as const) {
      const colSum = sankey.nodes.filter((n) => n.column === col).reduce((s, n) => s + n.value, 0);
      expect(colSum).toBe(9);
    }

    // Column 0: Meta Ads (4), TikTok Ads (2), pitchfork.com (2), Direct (1)
    const col0 = Object.fromEntries(sankey.nodes.filter((n) => n.column === 0).map((n) => [n.label, n]));
    expect(col0["Meta Ads"]).toMatchObject({ value: 4, filterKey: "source", filterValue: "meta" });
    expect(col0["TikTok Ads"]).toMatchObject({ value: 2, filterKey: "source", filterValue: "tiktok" });
    expect(col0["pitchfork.com"]).toMatchObject({ value: 2, filterKey: "source", filterValue: "pitchfork.com" });
    expect(col0["Direct"]).toMatchObject({ value: 1, filterKey: "source", filterValue: "direct" });

    // Column 1: Campaign nodes when campaign present, Country market when absent
    const col1 = Object.fromEntries(sankey.nodes.filter((n) => n.column === 1).map((n) => [n.label, n]));
    expect(col1["Launch US"]).toMatchObject({ value: 4, filterKey: "campaign", filterValue: "12020999" });
    expect(col1["TikTok Spark"]).toMatchObject({ value: 2, filterKey: "campaign", filterValue: "TikTok Spark" });
    expect(col1["US Market"]).toMatchObject({ value: 2, filterKey: "country", filterValue: "US" });
    expect(col1["DE Market"]).toMatchObject({ value: 1, filterKey: "country", filterValue: "DE" });

    // Column 2: DSP destinations + Audio Preview + Page View Only
    const col2 = Object.fromEntries(sankey.nodes.filter((n) => n.column === 2).map((n) => [n.label, n]));
    expect(col2["Spotify"]).toMatchObject({ value: 3, filterKey: "platform", filterValue: "spotify" });
    expect(col2["Apple Music"]).toMatchObject({ value: 1, filterKey: "platform", filterValue: "apple" });
    expect(col2["YouTube Music"]).toMatchObject({ value: 1, filterKey: "platform", filterValue: "youtube" });
    expect(col2["Audio Preview"]).toMatchObject({ value: 1 });
    expect(col2["Page View Only"]).toMatchObject({ value: 3 });

    // Column 3: Verified Outcomes
    const col3 = Object.fromEntries(sankey.nodes.filter((n) => n.column === 3).map((n) => [n.label, n]));
    expect(col3["App Handoff Confirmed"].value).toBe(2);
    expect(col3["App Bounce (<5s)"].value).toBe(1);
    expect(col3["DSP Web Redirect"].value).toBe(1);
    expect(col3["Pre-Save / Signup"].value).toBe(1);
    expect(col3["Audio Previewed"].value).toBe(1);
    expect(col3["Viewed (No Tap)"].value).toBe(3);

    // Every edge layer sums to totalEvents (3 transitions * 9 = 27 total edge weight)
    expect(sankey.links.reduce((sum, l) => sum + l.value, 0)).toBe(27);

    // Filtering by source=direct narrows Sankey to just Direct -> DE Market -> Spotify -> Pre-Save / Signup
    const directSankey = await getAttributionSankey(env, link.id, 30, { source: "direct" });
    expect(directSankey.totalEvents).toBe(1);
    expect(directSankey.nodes.map((n) => n.label)).toEqual([
      "Direct",
      "DE Market",
      "Spotify",
      "Pre-Save / Signup"
    ]);
  });

  it("buckets long-tail nodes beyond top 6 per column into Other while conserving edge weights", async () => {
    const { db, raw } = createSqliteD1();
    const { kv } = createMemoryKv();
    const env = { DB: db, LINK_CACHE: kv } as unknown as RuntimeEnv;
    const track = await upsertTrackFromImport(env, {
      provider: "spotify",
      sourceUrl: "https://open.spotify.com/track/tail1",
      title: "Long Tail",
      artistName: "Derpcat",
      destinations: { spotify: "https://open.spotify.com/track/tail1" }
    });
    const link = await createLink(env, {
      linkName: "Long Tail",
      slug: "long-tail",
      trackId: track.id,
      mode: "live",
      destinations: { spotify: "https://open.spotify.com/track/tail1" }
    });

    // Insert 8 distinct countries with descending counts (10, 9, 8, 7, 6, 5, 2, 1 = 48 events)
    const countries = [
      { cc: "US", n: 10 },
      { cc: "GB", n: 9 },
      { cc: "DE", n: 8 },
      { cc: "FR", n: 7 },
      { cc: "CA", n: 6 },
      { cc: "AU", n: 5 },
      { cc: "BR", n: 2 },
      { cc: "JP", n: 1 }
    ];
    let idx = 0;
    for (const { cc, n } of countries) {
      for (let i = 0; i < n; i += 1) {
        insertEvent(raw, {
          id: `tail_${idx++}`,
          linkId: link.id,
          kind: "click",
          platform: "spotify",
          country: cc,
          handoffStatus: "app_opened"
        });
      }
    }

    const sankey = await getAttributionSankey(env, link.id, 30);
    expect(sankey.totalEvents).toBe(48);
    const col1Nodes = sankey.nodes.filter((n) => n.column === 1);
    expect(col1Nodes).toHaveLength(7); // top 6 + Other
    const otherNode = col1Nodes.find((n) => n.label === "Other");
    expect(otherNode).toBeDefined();
    expect(otherNode!.value).toBe(3); // BR (2) + JP (1)
    expect(otherNode!.filterKey).toBeUndefined();
    expect(col1Nodes.reduce((s, n) => s + n.value, 0)).toBe(48);
  });
});

describe("Real Source-vs-Source Funnel Matrix (getSourceFunnelBreakdown)", () => {
  it("computes full conversion stages across source, campaign, ad, placement, and country groupings", async () => {
    const { env, link } = await seedFixture();

    const bySource = await getSourceFunnelBreakdown(env, link.id, 30, undefined, "source");
    expect(bySource.map((r) => r.key)).toEqual(["meta", "tiktok", "pitchfork.com", "direct"]);

    const metaRow = bySource.find((r) => r.key === "meta")!;
    expect(metaRow).toMatchObject({
      key: "meta",
      label: "Meta Ads",
      groupBy: "source",
      landingHits: 3,
      verifiedViews: 2,
      audioPlays: 2,
      qualifiedTaps: 2,
      appHandoffs: 1,
      presaves: 0
    });
    expect(metaRow.viewRate).toBeCloseTo(2 / 3);
    expect(metaRow.tapCtr).toBeCloseTo(1);
    expect(metaRow.handoffRate).toBeCloseTo(0.5);
    expect(metaRow.cleanShare).toBeCloseTo(4 / 5); // 4 clean + 1 datacenter

    // Merged pitchfork.com across www and non-www URLs
    const pitchforkRow = bySource.find((r) => r.key === "pitchfork.com")!;
    expect(pitchforkRow).toMatchObject({
      label: "pitchfork.com",
      verifiedViews: 1,
      qualifiedTaps: 1,
      appHandoffs: 1
    });

    // Campaign grouping
    const byCampaign = await getSourceFunnelBreakdown(env, link.id, 30, undefined, "campaign");
    expect(byCampaign).toHaveLength(2);
    expect(byCampaign[0]).toMatchObject({
      key: "12020999",
      label: "Launch US",
      groupBy: "campaign",
      qualifiedTaps: 2,
      appHandoffs: 1
    });
    expect(byCampaign[1]).toMatchObject({
      key: "TikTok Spark",
      label: "TikTok Spark",
      groupBy: "campaign",
      qualifiedTaps: 1
    });

    // Ad grouping
    const byAd = await getSourceFunnelBreakdown(env, link.id, 30, undefined, "ad");
    expect(byAd.map((r) => r.key)).toEqual(["ad_reel_1", "tt_ad_9"]);

    // Placement grouping
    const byPlacement = await getSourceFunnelBreakdown(env, link.id, 30, undefined, "placement");
    expect(byPlacement.map((r) => r.key).sort()).toEqual(["For_You_Feed", "Instagram_Reels", "Instagram_Stories"]);

    // Country grouping
    const byCountry = await getSourceFunnelBreakdown(env, link.id, 30, undefined, "country");
    expect(byCountry.map((r) => r.key)).toEqual(["US", "GB", "DE"]);
    expect(byCountry[0]).toMatchObject({ key: "US", verifiedViews: 3, qualifiedTaps: 3, appHandoffs: 2 });
  });
});

describe("Enriched Global Catalog Geo Overview & API Wiring", () => {
  it("returns up to 100 countries and 60 cities with full geo coordinates and metrics in getCatalogOverview", async () => {
    const { db, raw } = createSqliteD1();
    const { kv } = createMemoryKv();
    const env = { DB: db, LINK_CACHE: kv } as unknown as RuntimeEnv;

    const track = await upsertTrackFromImport(env, {
      provider: "spotify",
      sourceUrl: "https://open.spotify.com/track/global1",
      title: "World Tour",
      artistName: "Derpcat",
      destinations: { spotify: "https://open.spotify.com/track/global1" }
    });
    const link = await createLink(env, {
      linkName: "World Tour",
      slug: "world-tour",
      trackId: track.id,
      mode: "live",
      destinations: { spotify: "https://open.spotify.com/track/global1" }
    });

    // Seed 25 distinct countries + cities (more than previous LIMIT 20)
    const countryCodes = [
      "US", "GB", "DE", "FR", "CA", "AU", "BR", "MX", "JP", "KR",
      "NL", "SE", "NO", "DK", "FI", "ES", "IT", "PL", "BE", "CH",
      "AT", "IE", "NZ", "SG", "AR"
    ];
    for (let i = 0; i < countryCodes.length; i += 1) {
      const cc = countryCodes[i];
      const lat = 10 + i;
      const lng = -20 + i * 2;
      insertEvent(raw, {
        id: `gv_${cc}`,
        linkId: link.id,
        kind: "view",
        country: cc,
        region: `Region ${cc}`,
        city: `City ${cc}`,
        latitude: lat,
        longitude: lng,
        audioPlayed: i % 2 === 0 ? 1 : 0,
        intentScore: 70 + i
      });
      insertEvent(raw, {
        id: `gc_${cc}`,
        linkId: link.id,
        kind: "click",
        platform: i % 3 === 0 ? "apple" : "spotify",
        country: cc,
        region: `Region ${cc}`,
        city: `City ${cc}`,
        latitude: lat,
        longitude: lng,
        handoffStatus: "app_opened",
        intentScore: 80 + i
      });
    }

    const overview = await getCatalogOverview(env, 30);
    expect(overview.topCountries).toHaveLength(25);
    expect(overview.topCities).toHaveLength(25);

    const usCountry = overview.topCountries.find((c) => c.country === "US")!;
    expect(usCountry).toMatchObject({
      country: "US",
      latitude: 10,
      longitude: -20,
      views: 1,
      clicks: 1,
      ctr: 1,
      audioPlays: 1,
      audioPlayRate: 1,
      appHandoffs: 1,
      handoffRate: 1,
      topPlatform: "apple",
      avgIntentScore: 75
    });

    const usCity = overview.topCities.find((c) => c.city === "City US")!;
    expect(usCity).toMatchObject({
      country: "US",
      region: "Region US",
      city: "City US",
      latitude: 10,
      longitude: -20,
      topPlatform: "apple"
    });

    // Verify GET /api/admin/catalog-stats serves all 25 enriched countries & cities
    const apiEnv = { ...env, LINKBEAM_API_TOKEN: "secret-token" } as unknown as RuntimeEnv;
    Object.assign(mockWorkerEnv, apiEnv);
    const res = await handleCatalogStats({
      request: new Request("https://links.example.com/api/admin/catalog-stats?days=30", {
        headers: { authorization: "Bearer secret-token" }
      }),
      url: new URL("https://links.example.com/api/admin/catalog-stats?days=30"),
      locals: { runtime: { env: apiEnv } }
    } as never);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.overview.topCountries).toHaveLength(25);
    expect(body.overview.topCities).toHaveLength(25);
  });

  it("wires attributionSankey, sourceFunnels, metaTotals, Meta CPA attachment, source filter, and confirmedStreams in /api/admin/links/[id]/analytics", async () => {
    const { env, store, link } = await seedFixture();

    // Pre-populate fresh Meta insights & campaign name cache matching campaign 12020999 ("Launch US")
    store.set(
      "swr:meta-campaign-names:12020999",
      JSON.stringify({ fetchedAt: Date.now(), value: { "12020999": "Launch US" } })
    );
    store.set(
      "swr:meta-insights:act_555:30:viewcontent",
      JSON.stringify({
        fetchedAt: Date.now(),
        value: {
          fetchedAt: new Date().toISOString(),
          currency: "USD",
          campaigns: [
            {
              campaignId: "12020999",
              campaignName: "Launch US",
              spend: 40,
              impressions: 5000,
              clicks: 120,
              metaResults: 18,
              costPerResult: 40 / 18
            }
          ]
        }
      })
    );

    const apiEnv = {
      ...env,
      LINKBEAM_API_TOKEN: "secret-token",
      META_AD_ACCOUNT_ID: "act_555",
      META_ACCESS_TOKEN: "tok_meta"
    } as unknown as RuntimeEnv;
    Object.assign(mockWorkerEnv, apiEnv);

    const url = new URL(`https://links.example.com/api/admin/links/${link.id}/analytics?days=30&funnelGroup=campaign`);
    const res = await handleLinkAnalytics({
      params: { id: link.id },
      request: new Request(url.toString(), { headers: { authorization: "Bearer secret-token" } }),
      url,
      locals: { runtime: { env: apiEnv } }
    } as never);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;

    expect(body.funnelGroup).toBe("campaign");
    expect(body.attributionSankey.totalEvents).toBe(9);
    expect(body.conversionFunnel.confirmedStreams).toBe(2400);
    expect(body.conversionFunnel.estimatedRevenueUsd).toBeCloseTo(9.6);
    expect(body.conversionFunnel.oauthPresaves).toBe(2);
    expect(body.conversionFunnel.botFilteredHits).toBe(1);
    expect(body.conversionFunnel.bouncedTaps).toBe(1);
    expect(body.conversionFunnel.webFallbackTaps).toBe(1);

    expect(body.metaTotals).toEqual({
      spend: 40,
      impressions: 5000,
      metaClicks: 120,
      metaResults: 18,
      currency: "USD"
    });

    const launchRow = body.sourceFunnels.find((r: any) => r.key === "12020999");
    expect(launchRow).toMatchObject({
      key: "12020999",
      label: "Launch US",
      qualifiedTaps: 2,
      appHandoffs: 1,
      spend: 40,
      impressions: 5000,
      metaClicks: 120,
      costPerTap: 20, // 40 / 2
      costPerHandoff: 40 // 40 / 1
    });

    // Cross-filtering via ?source=tiktok
    const filteredUrl = new URL(`https://links.example.com/api/admin/links/${link.id}/analytics?days=30&source=tiktok`);
    const filteredRes = await handleLinkAnalytics({
      params: { id: link.id },
      request: new Request(filteredUrl.toString(), { headers: { authorization: "Bearer secret-token" } }),
      url: filteredUrl,
      locals: { runtime: { env: apiEnv } }
    } as never);
    expect(filteredRes.status).toBe(200);
    const filteredBody = (await filteredRes.json()) as any;
    expect(filteredBody.funnelGroup).toBe("source");
    expect(filteredBody.attributionSankey.totalEvents).toBe(2);
    expect(filteredBody.sourceFunnels).toHaveLength(1);
    expect(filteredBody.sourceFunnels[0].key).toBe("tiktok");
  });
});

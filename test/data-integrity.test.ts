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

import { artworkPublicPath, canCacheArtwork } from "../src/lib/artwork";
import { isBot, isQualifiedTap } from "../src/lib/bots";
import { scrubExpiredCapiLogPii } from "../src/lib/capi-log";
import { createLink, upsertTrackFromImport } from "../src/lib/db";
import { effectiveLinkMode } from "../src/lib/effective-mode";
import { actionCount, costPerAction } from "../src/lib/meta-ads-insights";
import { recordMetricEvent, visitorHashFromRequest } from "../src/lib/metrics";
import { handleOutbound } from "../src/lib/outbound-handler";
import { verifyBearerToken, type RuntimeEnv } from "../src/lib/runtime";
import { exportLabelStats, getFunnelStats, getUniqueTimeseries } from "../src/lib/stats";
import {
  buildPixelScript,
  createEventId,
  deleteExpiredMetaEventClaims,
  getMetaCookiesToSet,
  preferredPlatformFromRequest,
  processConversionDlqBatch,
  processConversionQueueBatch,
  queueMetaEvent,
  sendMetaBatch,
  trackingAttribution,
  type ConversionQueueMessage
} from "../src/lib/tracking";
import { POST as handleViewBeacon } from "../src/pages/api/view";
import { GET as handleRobotsTxt } from "../src/pages/robots.txt";
import { GET as handleSitemapXml } from "../src/pages/sitemap.xml";
import type { SmartLink, Track } from "../src/lib/types";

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

describe("P0 bot filter and qualification gate", () => {
  it("allows real social in-app browsers and Cubot phones when JS sr telemetry is present", () => {
    const humanUas = [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 BytedanceWebview/d8a21c6 Musical_ly_37.1.0",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Instagram 352.0.0.21.98",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 [FBAN/FBIOS;FBAV/488.0.0]",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Snapchat/13.12.0",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Twitter for iPhone",
      "Mozilla/5.0 (Linux; Android 14; CUBOT KINGKONG X) AppleWebKit/537.36 Chrome/129.0.0.0 Mobile Safari/537.36",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Pinterest/iOS",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 LinkedInApp"
    ];

    for (const ua of humanUas) {
      const req = new Request("https://links.dolmengatemedia.com/out/test/spotify?eid=click_12345678&sr=390x844", {
        headers: { "user-agent": ua }
      });
      expect(isBot(req), `UA falsely flagged as bot: ${ua}`).toBe(false);
      expect(isQualifiedTap(req), `Human tap rejected: ${ua}`).toBe(true);
    }
  });

  it("blocks crawlers, empty UAs, prefetches, HEAD, and normal browser GETs without sr", () => {
    const blockedRequests = [
      new Request("https://links.dolmengatemedia.com/out/test/spotify?sr=390x844", { headers: { "user-agent": "Mozilla/5.0 (compatible; Googlebot/2.1)" } }),
      new Request("https://links.dolmengatemedia.com/out/test/spotify?sr=390x844", { headers: { "user-agent": "Applebot/0.1" } }),
      new Request("https://links.dolmengatemedia.com/out/test/spotify?sr=390x844", { headers: { "user-agent": "Facebot" } }),
      new Request("https://links.dolmengatemedia.com/out/test/spotify?sr=390x844", { headers: { "user-agent": "TokenFoundryBot/1.0" } }),
      new Request("https://links.dolmengatemedia.com/out/test/spotify?sr=390x844"),
      new Request("https://links.dolmengatemedia.com/out/test/spotify?sr=390x844", {
        headers: { "user-agent": "Mozilla/5.0 Chrome/130.0.0.0", "sec-purpose": "prefetch" }
      }),
      new Request("https://links.dolmengatemedia.com/out/test/spotify?sr=390x844", {
        method: "HEAD",
        headers: { "user-agent": "Mozilla/5.0 Chrome/130.0.0.0" }
      }),
      // Crawler spoofing normal Chrome UA without JS sr telemetry:
      new Request("https://links.dolmengatemedia.com/out/test/spotify?eid=click_12345678", {
        headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0" }
      })
    ];

    for (const req of blockedRequests) {
      expect(isQualifiedTap(req)).toBe(false);
    }
  });
});

describe("P0 click ledger deduplication and outbound behavior", () => {
  it("deduplicates 10 rage-taps on one eid into 1 ledger row (taps=10), 1 daily click, and 1 queue message", async () => {
    const { db, raw } = createSqliteD1();
    const sent: ConversionQueueMessage[] = [];
    const env = {
      DB: db,
      LINK_CACHE: createMemoryKv(),
      CONVERSION_EVENTS: { send: async (msg: ConversionQueueMessage) => { sent.push(msg); } }
    } as unknown as RuntimeEnv;
    Object.assign(mockWorkerEnv, env);

    const track = await upsertTrackFromImport(env, {
      provider: "spotify",
      sourceUrl: "https://open.spotify.com/track/abc",
      isrc: "QZPEW2583956",
      title: "Bittersweet Anima",
      artistName: "Talurre",
      destinations: { spotify: "https://open.spotify.com/track/abc" }
    });
    const link = await createLink(env, {
      linkName: "Bittersweet Anima",
      slug: "bittersweet-anima",
      trackId: track.id,
      mode: "live",
      destinations: { spotify: "https://open.spotify.com/track/abc" }
    });

    const eid = `click_${link.id}_spotify_same1234`;
    const ua = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148";

    // First: a crawler hits the exact same eid WITHOUT sr -> must redirect 302, write unqualified row, zero Meta,
    // and NOT poison the eid so a real fan tap afterward still counts!
    const crawlerPending: Promise<unknown>[] = [];
    const crawlerRes = await handleOutbound({
      params: { slug: link.slug, platform: "spotify" },
      request: new Request(`https://links.dolmengatemedia.com/out/${link.slug}/spotify?eid=${eid}`, {
        headers: { "user-agent": ua }
      }),
      redirect: (loc: string, status: number) => new Response(null, { status, headers: { location: loc } }),
      locals: {
        runtime: { env },
        cfContext: { waitUntil: (p: Promise<unknown>) => crawlerPending.push(p) }
      }
    } as never);
    await Promise.all(crawlerPending);
    expect(crawlerRes.status).toBe(302);
    expect(sent).toHaveLength(0);

    // Next: a real fan taps 10 times with the same eid + sr
    for (let i = 0; i < 10; i++) {
      const pending: Promise<unknown>[] = [];
      const res = await handleOutbound({
        params: { slug: link.slug, platform: "spotify" },
        request: new Request(
          `https://links.dolmengatemedia.com/out/${link.slug}/spotify?eid=${eid}&sr=390x844&utm_source=ig`,
          { headers: { "user-agent": ua, referer: `https://links.dolmengatemedia.com/${link.slug}` } }
        ),
        redirect: (loc: string, status: number) => new Response(null, { status, headers: { location: loc } }),
        locals: {
          runtime: { env },
          cfContext: { waitUntil: (p: Promise<unknown>) => pending.push(p) }
        }
      } as never);
      await Promise.all(pending);
      expect(res.status).toBe(302);
    }

    const qualifiedRows = raw
      .prepare("SELECT taps, qualified, event_id FROM metric_events WHERE link_id = ? AND qualified = 1")
      .all(link.id) as Array<{ taps: number; qualified: number; event_id: string }>;
    expect(qualifiedRows).toHaveLength(1);
    expect(qualifiedRows[0].taps).toBe(10);
    expect(qualifiedRows[0].event_id).toBe(eid);

    const daily = raw
      .prepare("SELECT clicks FROM daily_metrics WHERE link_id = ? AND platform = 'spotify'")
      .get(link.id) as { clicks: number };
    expect(daily.clicks).toBe(1);

    // Meta queue received exactly 1 event with canonical landing page event_source_url (not /out/...):
    expect(sent).toHaveLength(1);
    expect(sent[0].event.eventSourceUrl).toBe(`https://links.dolmengatemedia.com/${link.slug}?utm_source=ig`);
    expect(sent[0].event.referrer).toBeUndefined();

    // Funnel excludes unqualified crawler hit
    const funnel = await getFunnelStats(env, link.id, 7);
    expect(funnel.viewContents).toBe(1);
  });

  it("produces zero DB or queue writes for demo=1 outbound clicks", async () => {
    const { db, raw } = createSqliteD1();
    const sent: ConversionQueueMessage[] = [];
    const env = {
      DB: db,
      LINK_CACHE: createMemoryKv(),
      CONVERSION_EVENTS: { send: async (msg: ConversionQueueMessage) => { sent.push(msg); } }
    } as unknown as RuntimeEnv;
    Object.assign(mockWorkerEnv, env);

    const track = await upsertTrackFromImport(env, {
      provider: "demo",
      sourceUrl: "https://open.spotify.com/track/demo1",
      title: "Demon Cake",
      artistName: "Derpcat",
      destinations: { spotify: "https://open.spotify.com/track/demo1" }
    });
    await createLink(env, {
      linkName: "Demon Cake",
      slug: "demon-cake",
      trackId: track.id,
      mode: "live",
      destinations: { spotify: "https://open.spotify.com/track/demo1" }
    });

    const pending: Promise<unknown>[] = [];
    const res = await handleOutbound({
      params: { slug: "demon-cake", platform: "spotify" },
      request: new Request("https://links.dolmengatemedia.com/out/demon-cake/spotify?demo=1&sr=1440x900", {
        headers: { "user-agent": "Mozilla/5.0 Chrome/130.0.0.0" }
      }),
      redirect: (loc: string, status: number) => new Response(null, { status, headers: { location: loc } }),
      locals: {
        runtime: { env },
        cfContext: { waitUntil: (p: Promise<unknown>) => pending.push(p) }
      }
    } as never);
    await Promise.all(pending);

    expect(res.status).toBe(302);
    expect(sent).toHaveLength(0);
    expect((raw.prepare("SELECT count(*) AS c FROM metric_events").get() as { c: number }).c).toBe(0);
    expect((raw.prepare("SELECT count(*) AS c FROM daily_metrics").get() as { c: number }).c).toBe(0);
  });
});

describe("P1 waterfall bridge, Meta queue/DLQ integrity, and reporting", () => {
  it("lets two waterfall UPCs sharing one ISRC keep separate release dates, modes, and exported stats", async () => {
    const { db } = createSqliteD1();
    const env = { DB: db, LINK_CACHE: createMemoryKv() } as unknown as RuntimeEnv;

    const track = await upsertTrackFromImport(env, {
      provider: "label-bridge",
      sourceUrl: "isrc:QZPEW2583956",
      isrc: "QZPEW2583956",
      title: "Starlight",
      artistName: "Derpcat",
      destinations: { spotify: "https://open.spotify.com/track/starlight" }
    });

    const drop1 = await createLink(env, {
      linkName: "Starlight Single",
      slug: "starlight-single",
      trackId: track.id,
      mode: "presave",
      releaseKey: "derpcat-starlight-single",
      upc: "199000000001",
      releaseAt: "2020-01-01T00:00:00Z",
      destinations: { spotify: "https://open.spotify.com/track/starlight" }
    });

    const drop2 = await createLink(env, {
      linkName: "Demon Cake EP",
      slug: "demon-cake-ep",
      trackId: track.id,
      mode: "presave",
      releaseKey: "derpcat-demon-cake-ep",
      upc: "199000000002",
      releaseAt: "2099-01-01T00:00:00Z",
      destinations: { spotify: "https://open.spotify.com/track/starlight" }
    });

    expect(effectiveLinkMode(drop1)).toBe("live");
    expect(effectiveLinkMode(drop2)).toBe("presave");

    const req = new Request("https://links.dolmengatemedia.com/out/starlight-single/spotify?sr=390x844", {
      headers: { "user-agent": "Mozilla/5.0 Chrome/130.0.0.0", cookie: "_fbp=fb.1.1700000000.12345" }
    });
    await recordMetricEvent(env, { linkId: drop1.id, kind: "click", platform: "spotify", request: req, eventId: "click_d1_1", qualified: true });
    await recordMetricEvent(env, { linkId: drop1.id, kind: "click", platform: "spotify", request: req, eventId: "click_d1_1", qualified: true });
    await recordMetricEvent(env, { linkId: drop2.id, kind: "presave", platform: "spotify", request: req, eventId: "presave_d2_1", qualified: true });

    const exported = await exportLabelStats(env, 30);
    const r1 = exported.find((r) => r.releaseKey === "derpcat-starlight-single");
    const r2 = exported.find((r) => r.releaseKey === "derpcat-demon-cake-ep");
    expect(r1).toMatchObject({ upc: "199000000001", isrc: "QZPEW2583956", qualifiedClicks: 1, uniqueVisitors: 1, rawTaps: 2 });
    expect(r2).toMatchObject({ upc: "199000000002", isrc: "QZPEW2583956", qualifiedClicks: 1, uniqueVisitors: 1, rawTaps: 1 });
  });

  it("logs missing Meta config failures, archives DLQ messages, keeps 90d claims, and scrubs 30d PII", async () => {
    const { db, raw } = createSqliteD1();
    const env = { DB: db, LINK_CACHE: createMemoryKv() } as unknown as RuntimeEnv;

    const event = {
      eventName: "ViewContent",
      eventId: "click_test_12345678",
      eventTime: Math.floor(Date.now() / 1000),
      actionSource: "website" as const,
      eventSourceUrl: "https://links.dolmengatemedia.com/test",
      ip: "203.0.113.10",
      userAgent: "Mozilla/5.0 Test",
      linkId: "lnk_1",
      slug: "test",
      trackTitle: "Test",
      artistName: "Talurre"
    };

    // Missing config must log failure AND return retryable: false so queue acks instead of burning retries
    const res = await sendMetaBatch(env, [event], { kind: "click:queue" });
    expect(res.status).toBe("failed");
    expect(res.retryable).toBe(false);
    expect((raw.prepare("SELECT status, error_message FROM capi_log").get() as { status: string; error_message: string })).toEqual({
      status: "failed",
      error_message: "Meta CAPI not configured"
    });

    // Queue batch acks permanent 4xx / missing config
    const ack = vi.fn();
    const retry = vi.fn();
    await processConversionQueueBatch(
      {
        queue: "linkbeam-conversions",
        messages: [{ body: { kind: "click", event, queuedAt: Date.now() }, attempts: 1, ack, retry }]
      } as unknown as MessageBatch<ConversionQueueMessage>,
      env
    );
    expect(ack).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();

    // DLQ consumer persists into capi_dlq and acks
    const dlqAck = vi.fn();
    await processConversionDlqBatch(
      {
        queue: "linkbeam-conversions-dlq",
        messages: [{ body: { kind: "click", event, queuedAt: Date.now() }, attempts: 5, ack: dlqAck, retry: vi.fn() }]
      } as unknown as MessageBatch<ConversionQueueMessage>,
      env
    );
    expect(dlqAck).toHaveBeenCalledTimes(1);
    expect((raw.prepare("SELECT count(*) AS c FROM capi_dlq WHERE event_id = ?").get(event.eventId) as { c: number }).c).toBe(1);

    // 90-day claim TTL keeps 30-day claims and deletes 100-day claims
    raw.exec(`
      INSERT INTO meta_event_claims (claim_key, created_at) VALUES ('keep_30d', datetime('now', '-30 days'));
      INSERT INTO meta_event_claims (claim_key, created_at) VALUES ('drop_100d', datetime('now', '-100 days'));
    `);
    const deletedClaims = await deleteExpiredMetaEventClaims(env);
    expect(deletedClaims).toBe(1);
    expect((raw.prepare("SELECT claim_key FROM meta_event_claims").all() as Array<{ claim_key: string }>).map((r) => r.claim_key)).toEqual(["keep_30d"]);

    // 30-day PII scrub strips ip & userAgent from old capi_log rows only
    raw.exec(`UPDATE capi_log SET created_at = datetime('now', '-45 days') WHERE event_id = '${event.eventId}'`);
    const scrubbed = await scrubExpiredCapiLogPii(env, 30);
    expect(scrubbed).toBe(2);
    const afterPayload = JSON.parse(
      (raw.prepare("SELECT payload FROM capi_log WHERE event_id = ?").get(event.eventId) as { payload: string }).payload
    );
    expect(afterPayload.ip).toBeUndefined();
    expect(afterPayload.userAgent).toBeUndefined();
    expect(afterPayload.eventName).toBe("ViewContent");
  });

  it("picks one priority Meta action_type instead of double-counting overlapping actions", () => {
    const actions = [
      { action_type: "omni_view_content", value: "42" },
      { action_type: "offsite_conversion.fb_pixel_view_content", value: "40" },
      { action_type: "view_content", value: "42" }
    ];
    const costs = [
      { action_type: "omni_view_content", value: "0.21" },
      { action_type: "offsite_conversion.fb_pixel_view_content", value: "0.25" }
    ];
    expect(actionCount(actions, "ViewContent")).toBe(40);
    expect(costPerAction(costs, "ViewContent", "offsite_conversion.fb_pixel_view_content")).toBe(0.25);
  });

  it("preserves external referrer and landing event_source_url on click CAPI events", async () => {
    const { db } = createSqliteD1();
    const sent: ConversionQueueMessage[] = [];
    const env = {
      DB: db,
      LINK_CACHE: createMemoryKv(),
      CONVERSION_EVENTS: { send: async (msg: ConversionQueueMessage) => { sent.push(msg); } }
    } as unknown as RuntimeEnv;
    Object.assign(mockWorkerEnv, env);
    const link = {
      id: "lnk_x",
      slug: "bittersweet-anima",
      mode: "live",
      track: { title: "Bittersweet Anima", artist_name: "Talurre", isrc: "QZ1234567890", release_at: null }
    } as unknown as SmartLink;

    const req = new Request(
      "https://links.dolmengatemedia.com/out/bittersweet-anima/spotify?eid=click_lnk_x_spotify_12345678&track_only=1&sr=390x844&utm_campaign=launch",
      {
        headers: {
          "user-agent": "Mozilla/5.0 Chrome/130.0.0.0",
          referer: "https://links.dolmengatemedia.com/bittersweet-anima"
        }
      }
    );

    await queueMetaEvent(env, req, link, {
      kind: "click",
      eventName: "ViewContent",
      eventId: "click_lnk_x_spotify_12345678",
      platform: "spotify",
      cookies: {
        fbp: "fb.1.1.1",
        attribution: { referrer: "https://l.instagram.com/", utmSource: "ig", utmCampaign: "launch" }
      }
    });

    expect(sent).toHaveLength(1);
    expect(sent[0].event.eventSourceUrl).toBe(
      "https://links.dolmengatemedia.com/bittersweet-anima?utm_source=ig&utm_campaign=launch"
    );
    expect(sent[0].event.referrer).toBe("https://l.instagram.com/");
  });
});

describe("Wave 2: Opus Speed, SEO, Attribution, JS-Verified Views & Bearer M2M Auth", () => {
  it("preserves external YouTube referrer & landingPath across same-origin outbound taps", () => {
    const landing = new Request("https://links.dolmengatemedia.com/elin-forever", {
      headers: { referer: "https://www.youtube.com/watch?v=abc123" }
    });
    const cookies = getMetaCookiesToSet(landing);
    const attrCookie = cookies.find((c) => c.name === "_dg_attr");
    expect(attrCookie).toBeTruthy();

    const outbound = new Request("https://links.dolmengatemedia.com/out/elin-forever/spotify?sr=390x844", {
      headers: {
        cookie: `_dg_attr=${attrCookie!.value}`,
        referer: "https://links.dolmengatemedia.com/elin-forever"
      }
    });
    expect(getMetaCookiesToSet(outbound).some((c) => c.name === "_dg_attr")).toBe(false);
    expect(trackingAttribution(outbound)).toEqual({
      referrer: "https://www.youtube.com/watch?v=abc123",
      landingPath: "/elin-forever"
    });
  });

  it("resets stale Meta campaign attribution on a fresh external YouTube visit while keeping _fbc", () => {
    const adVisit = new Request(
      "https://links.dolmengatemedia.com/release-a?utm_source=meta&utm_campaign=launch_a&fbclid=fb_123",
      { headers: { referer: "https://l.instagram.com/" } }
    );
    const adCookies = getMetaCookiesToSet(adVisit);
    const attrCookie = adCookies.find((c) => c.name === "_dg_attr")!;
    const fbcCookie = adCookies.find((c) => c.name === "_fbc")!;
    const vidCookie = adCookies.find((c) => c.name === "_dg_vid")!;

    const youtubeVisit = new Request("https://links.dolmengatemedia.com/release-b", {
      headers: {
        cookie: `_fbp=fb.1.1.1; _dg_vid=${vidCookie.value}; _fbc=${fbcCookie.value}; _dg_attr=${attrCookie.value}`,
        referer: "https://www.youtube.com/"
      }
    });
    const nextCookies = getMetaCookiesToSet(youtubeVisit, { refreshVisitorId: true });
    expect(nextCookies.find((c) => c.name === "_dg_vid")?.value).toBe(vidCookie.value);
    expect(nextCookies.some((c) => c.name === "_fbc")).toBe(false);
    const nextAttr = trackingAttribution(youtubeVisit, nextCookies);
    expect(nextAttr).toEqual({
      referrer: "https://www.youtube.com/",
      landingPath: "/release-b"
    });
    expect(nextAttr.utmCampaign).toBeUndefined();
  });

  it("classifies ttclid and gclid/wbraid/gbraid without storing raw click IDs or YouTube si", () => {
    const tt = trackingAttribution(new Request("https://links.dolmengatemedia.com/s?ttclid=tt_xyz&si=yt_share"));
    expect(tt.utmSource).toBe("tiktok");
    expect(tt.utmMedium).toBe("paid");

    const gg = trackingAttribution(new Request("https://links.dolmengatemedia.com/s?gbraid=gb_123"));
    expect(gg.utmSource).toBe("google");
    expect(gg.utmMedium).toBe("paid");
  });

  it("prefers _dg_vid over _fbp for visitor_hash", async () => {
    const req = new Request("https://links.dolmengatemedia.com/song", {
      headers: { cookie: "_fbp=fb.1.1.fbp; _dg_vid=dg.1.vid" }
    });
    const withVid = await visitorHashFromRequest(req);
    const onlyFbp = await visitorHashFromRequest(
      new Request("https://links.dolmengatemedia.com/song", { headers: { cookie: "_fbp=fb.1.1.fbp" } })
    );
    expect(withVid).not.toBe("");
    expect(withVid).not.toBe(onlyFbp);
  });

  it("enforces JS-verified PageViews via POST /api/view with dedup, origin check, and landing event_source_url", async () => {
    const { db, raw } = createSqliteD1();
    const sent: ConversionQueueMessage[] = [];
    const env = {
      DB: db,
      LINK_CACHE: createMemoryKv(),
      META_PIXEL_ID: "123456",
      META_ACCESS_TOKEN: "tok",
      CONVERSION_EVENTS: { send: async (msg: ConversionQueueMessage) => { sent.push(msg); } }
    } as unknown as RuntimeEnv;
    Object.assign(mockWorkerEnv, env);

    const track = await upsertTrackFromImport(env, {
      provider: "label-bridge",
      sourceUrl: "https://open.spotify.com/track/viewtest",
      title: "Bittersweet Anima",
      artistName: "Talurre",
      destinations: { spotify: "https://open.spotify.com/track/viewtest" }
    });
    const link = await createLink(env, {
      linkName: "Bittersweet Anima",
      slug: "bittersweet-anima",
      trackId: track.id,
      mode: "live",
      destinations: { spotify: "https://open.spotify.com/track/viewtest" }
    });

    // 1. Plain SSR diagnostic row (qualified=0) must NOT count in funnel or daily_metrics
    await recordMetricEvent(env, {
      linkId: link.id,
      kind: "view",
      request: new Request("https://links.dolmengatemedia.com/bittersweet-anima"),
      qualified: false
    });
    expect((await getFunnelStats(env, link.id, 7)).pageViews).toBe(0);

    // 2. Cross-origin or missing sr rejected
    const badOrigin = await handleViewBeacon({
      request: new Request(`https://links.dolmengatemedia.com/api/view?slug=bittersweet-anima&eid=view_${link.id}_abc12345&sr=390x844`, {
        method: "POST",
        headers: { origin: "https://evil.example", "user-agent": "Mozilla/5.0 Chrome/130.0.0.0" }
      }),
      locals: { runtime: { env } }
    } as never);
    expect(badOrigin.status).toBe(403);

    const eid = createEventId("view", link, "pageview");
    const callBeacon = async () => {
      const pending: Promise<unknown>[] = [];
      const res = await handleViewBeacon({
        request: new Request(
          `https://links.dolmengatemedia.com/api/view?slug=bittersweet-anima&eid=${encodeURIComponent(eid)}&sr=390x844`,
          {
            method: "POST",
            headers: {
              origin: "https://links.dolmengatemedia.com",
              referer: "https://links.dolmengatemedia.com/bittersweet-anima",
              cookie: "_dg_vid=dg.1.user1",
              "user-agent": "Mozilla/5.0 Chrome/130.0.0.0"
            }
          }
        ),
        locals: { runtime: { env }, cfContext: { waitUntil: (p: Promise<unknown>) => pending.push(p) } }
      } as never);
      await Promise.all(pending);
      return res;
    };

    // 3. First verified beacon counts 1 view + queues 1 PageView with landing page URL; replay counts 0
    expect((await callBeacon()).status).toBe(204);
    expect((await callBeacon()).status).toBe(204);

    expect((await getFunnelStats(env, link.id, 7)).pageViews).toBe(1);
    const uniqueSeries = await getUniqueTimeseries(env, link.id, 7);
    expect(uniqueSeries.reduce((sum, p) => sum + p.views, 0)).toBe(1);
    const daily = raw
      .prepare("SELECT COALESCE(SUM(views), 0) AS views FROM daily_metrics WHERE link_id = ?")
      .get(link.id) as { views: number };
    expect(daily.views).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0].event.eventName).toBe("PageView");
    expect(sent[0].event.eventId).toBe(eid);
    expect(sent[0].event.eventSourceUrl).toBe("https://links.dolmengatemedia.com/bittersweet-anima");
  });

  it("sets _dg_dsp cookie on qualified outbound tap and parses preferred platform", async () => {
    const { db } = createSqliteD1();
    const env = { DB: db, LINK_CACHE: createMemoryKv() } as unknown as RuntimeEnv;
    Object.assign(mockWorkerEnv, env);

    const track = await upsertTrackFromImport(env, {
      provider: "label-bridge",
      sourceUrl: "https://music.apple.com/album/1",
      title: "Grug Funk",
      artistName: "RXTTEN",
      destinations: { apple: "https://music.apple.com/album/1" }
    });
    await createLink(env, {
      linkName: "Grug Funk",
      slug: "grug-funk",
      trackId: track.id,
      mode: "live",
      destinations: { apple: "https://music.apple.com/album/1" }
    });

    const pending: Promise<unknown>[] = [];
    const res = await handleOutbound({
      params: { slug: "grug-funk", platform: "apple" },
      request: new Request("https://links.dolmengatemedia.com/out/grug-funk/apple?sr=390x844&eid=click_lnk_1_apple_12345678", {
        headers: { "user-agent": "Mozilla/5.0 Chrome/130.0.0.0" }
      }),
      redirect: (loc: string, status: number) => new Response(null, { status, headers: { location: loc } }),
      locals: { runtime: { env }, cfContext: { waitUntil: (p: Promise<unknown>) => pending.push(p) } }
    } as never);
    await Promise.all(pending);

    const setCookies = res.headers.getSetCookie();
    expect(setCookies.some((c) => c.startsWith("_dg_dsp=apple;"))).toBe(true);
    expect(
      preferredPlatformFromRequest(
        new Request("https://links.dolmengatemedia.com/grug-funk", { headers: { cookie: "_dg_dsp=apple" } })
      )
    ).toBe("apple");
  });

  it("allows label-bridge artwork caching, versions artwork URLs, defers fbevents.js, and verifies Bearer M2M auth", async () => {
    expect(
      canCacheArtwork({
        provider: "label-bridge",
        sourceUrl: "release:test",
        title: "Test",
        artistName: "Artist",
        artworkUrl: "https://cdn.example/cover.jpg",
        destinations: {}
      })
    ).toBe(true);
    expect(
      artworkPublicPath({
        id: "trk_1",
        artwork_object_key: "artwork/trk_1.jpg",
        updated_at: "2026-12-29T00:00:00Z"
      } as unknown as Track)
    ).toContain("/artwork/trk_1?v=");

    const pixel = buildPixelScript({ pixelId: "123", pageViewEventId: "pv_1" });
    expect(pixel).toContain("requestIdleCallback");
    expect(pixel).toContain("fbq('track', 'PageView', {}, {eventID: \"pv_1\"})");

    const ok = await verifyBearerToken(
      new Request("https://links.dolmengatemedia.com/api/admin/links/upsert-release", {
        headers: { authorization: "Bearer super-secret-token" }
      }),
      "super-secret-token"
    );
    expect(ok).toBe(true);
    const denied = await verifyBearerToken(
      new Request("https://links.dolmengatemedia.com/api/admin/links/upsert-release", {
        headers: { authorization: "Bearer wrong-token" }
      }),
      "super-secret-token"
    );
    expect(denied).toBe(false);
    expect(
      await verifyBearerToken(
        new Request("https://links.dolmengatemedia.com/api/admin/links/upsert-release"),
        "super-secret-token"
      )
    ).toBe(false);
  });

  it("serves robots.txt and a sitemap.xml containing only live released links (never pre-release slugs)", async () => {
    const { db } = createSqliteD1();
    const env = {
      DB: db,
      LINK_CACHE: createMemoryKv(),
      PUBLIC_BASE_URL: "https://links.dolmengatemedia.com"
    } as unknown as RuntimeEnv;
    Object.assign(mockWorkerEnv, env);

    const t1 = await upsertTrackFromImport(env, {
      provider: "label-bridge",
      sourceUrl: "release:live",
      title: "Live Track",
      artistName: "Derpcat",
      destinations: { spotify: "https://open.spotify.com/track/live1" }
    });
    const t2 = await upsertTrackFromImport(env, {
      provider: "label-bridge",
      sourceUrl: "release:unreleased",
      title: "Secret Drop",
      artistName: "Talurre",
      destinations: { spotify: "https://open.spotify.com/track/pre1" }
    });

    await createLink(env, {
      linkName: "Live Track",
      slug: "live-track",
      trackId: t1.id,
      mode: "live",
      status: "published",
      destinations: { spotify: "https://open.spotify.com/track/live1" }
    });
    await createLink(env, {
      linkName: "Secret Drop",
      slug: "secret-drop",
      trackId: t2.id,
      mode: "presave",
      status: "published",
      releaseAt: "2099-01-01T00:00:00Z",
      destinations: { spotify: "https://open.spotify.com/track/pre1" }
    });

    const robotsRes = await handleRobotsTxt({
      request: new Request("https://links.dolmengatemedia.com/robots.txt"),
      locals: { runtime: { env } }
    } as never);
    const robots = await robotsRes.text();
    expect(robots).toContain("Disallow: /out/");
    expect(robots).toContain("Disallow: /api/");
    expect(robots).toContain("Sitemap: https://links.dolmengatemedia.com/sitemap.xml");

    const sitemapRes = await handleSitemapXml({
      request: new Request("https://links.dolmengatemedia.com/sitemap.xml"),
      locals: { runtime: { env } }
    } as never);
    const xml = await sitemapRes.text();
    expect(xml).toContain("https://links.dolmengatemedia.com/live-track");
    expect(xml).not.toContain("secret-drop");
  });
});

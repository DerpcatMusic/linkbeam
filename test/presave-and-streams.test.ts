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

import { createLink, upsertTrackFromImport } from "../src/lib/db";
import {
  buildSpotifyPresaveAuthUrl,
  computePkceChallenge,
  createPresaveStateCookieHeader,
  decryptToken,
  encryptToken,
  extractSpotifyTrackId,
  fulfillDuePresaves,
  generateOAuthState,
  generatePkcePair,
  PRESAVE_STATE_COOKIE,
  signPresaveState,
  SPOTIFY_PRESAVE_SCOPES,
  verifyPresaveState
} from "../src/lib/presave-oauth";
import * as runtime from "../src/lib/runtime";
import type { RuntimeEnv } from "../src/lib/runtime";
import { sha256Hex, type ConversionQueueMessage } from "../src/lib/tracking";
import { GET as handlePresaveStart } from "../src/pages/api/presave/spotify/start";
import { GET as handlePresaveCallback } from "../src/pages/api/presave/spotify/callback";
import { GET as handleAdminLinkPresaves } from "../src/pages/api/admin/links/[id]/presaves";
import { GET as handleGetStreamReports, POST as handlePostStreamReports } from "../src/pages/api/admin/stream-reports";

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

function configureEnv(overrides: Partial<RuntimeEnv> = {}) {
  const { db, raw } = createSqliteD1();
  const kv = createMemoryKv();
  const queuedMessages: ConversionQueueMessage[] = [];
  const queue = {
    send: async (msg: ConversionQueueMessage) => {
      queuedMessages.push(msg);
    }
  } as unknown as Queue<ConversionQueueMessage>;

  for (const key of Object.keys(mockWorkerEnv)) {
    delete mockWorkerEnv[key];
  }

  Object.assign(mockWorkerEnv, {
    DB: db,
    LINK_CACHE: kv,
    ARTWORK: {} as R2Bucket,
    CONVERSION_EVENTS: queue,
    PUBLIC_BASE_URL: "https://links.example.com",
    SPOTIFY_CLIENT_ID: "sp_client_123",
    SPOTIFY_CLIENT_SECRET: "sp_secret_456",
    PRESAVE_TOKEN_SECRET: "super-secret-presave-key-32-bytes!",
    ADMIN_SESSION_SECRET: "fallback-admin-secret",
    LINKBEAM_API_TOKEN: "admin_bearer_tok",
    META_CONVERSION_VALUE: "2",
    META_CURRENCY: "USD",
    ...overrides
  });

  return {
    env: mockWorkerEnv as unknown as RuntimeEnv,
    raw,
    queuedMessages
  };
}

function makeApiContext(request: Request, params: Record<string, string> = {}) {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    request,
    url: new URL(request.url),
    params,
    locals: {
      cfContext: {
        waitUntil: (promise: Promise<unknown>) => {
          pending.push(promise);
        }
      }
    }
  } as unknown as Parameters<typeof handlePresaveStart>[0];

  return {
    ctx,
    flush: async () => {
      await Promise.all(pending);
    }
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("PKCE, signed state, AES-GCM token crypto, and Spotify track ID extraction", () => {
  it("generates RFC 7636 PKCE pairs with matching S256 challenge and minimal auth URL", async () => {
    const first = await generatePkcePair();
    const second = await generatePkcePair();

    expect(first.codeVerifier).not.toBe(second.codeVerifier);
    expect(first.codeVerifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    expect(first.codeChallenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await computePkceChallenge(first.codeVerifier)).toBe(first.codeChallenge);

    const state = generateOAuthState();
    const authUrl = new URL(
      buildSpotifyPresaveAuthUrl({
        clientId: "cid_abc",
        redirectUri: "https://links.example.com/api/presave/spotify/callback",
        state,
        codeChallenge: first.codeChallenge
      })
    );

    expect(authUrl.origin + authUrl.pathname).toBe("https://accounts.spotify.com/authorize");
    expect(authUrl.searchParams.get("response_type")).toBe("code");
    expect(authUrl.searchParams.get("client_id")).toBe("cid_abc");
    expect(authUrl.searchParams.get("scope")).toBe(SPOTIFY_PRESAVE_SCOPES);
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authUrl.searchParams.get("code_challenge")).toBe(first.codeChallenge);
    expect(authUrl.searchParams.get("state")).toBe(state);
  });

  it("signs and verifies HMAC state cookies and rejects tampering, mismatch, or expiry", async () => {
    const secret = "hmac-state-secret-key";
    const now = 1_750_000_000;
    const payload = {
      state: "st_123456",
      codeVerifier: "verifier_abc",
      slug: "midnight-drive",
      linkId: "lnk_1",
      exp: now + 600
    };

    const signed = await signPresaveState(payload, secret);
    const verified = await verifyPresaveState(signed, secret, "st_123456", now + 10);
    expect(verified).toEqual(payload);

    // Tampered signature
    const tampered = `${signed.slice(0, -1)}${signed.endsWith("a") ? "b" : "a"}`;
    expect(await verifyPresaveState(tampered, secret, "st_123456", now + 10)).toBeNull();

    // State mismatch
    expect(await verifyPresaveState(signed, secret, "st_other", now + 10)).toBeNull();

    // Expired
    expect(await verifyPresaveState(signed, secret, "st_123456", now + 601)).toBeNull();

    const header = await createPresaveStateCookieHeader(payload, secret, true);
    expect(header).toContain(`${PRESAVE_STATE_COOKIE}=`);
    expect(header).toContain("HttpOnly");
    expect(header).toContain("SameSite=Lax");
    expect(header).toContain("Path=/api/presave");
    expect(header).toContain("Secure");
  });

  it("round-trips AES-GCM token encryption with unique IVs and rejects wrong keys or tampering", async () => {
    const envWithPresave = {
      PRESAVE_TOKEN_SECRET: "presave-specific-secret",
      ADMIN_SESSION_SECRET: "admin-fallback-secret"
    };
    const envFallback = {
      ADMIN_SESSION_SECRET: "admin-fallback-secret"
    };

    const plaintext = "BQA_spotify_refresh_token_secret_9876543210";
    const enc1 = await encryptToken(plaintext, envWithPresave);
    const enc2 = await encryptToken(plaintext, envWithPresave);

    expect(enc1).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(enc1).not.toBe(enc2);
    expect(await decryptToken(enc1, envWithPresave)).toBe(plaintext);
    expect(await decryptToken(enc2, "presave-specific-secret")).toBe(plaintext);

    // Wrong key fails AES-GCM auth tag
    await expect(decryptToken(enc1, envFallback)).rejects.toThrow();

    // Tampered ciphertext fails AES-GCM auth tag
    const parts = enc1.split(".");
    const flipped = parts[2].slice(0, -2) + (parts[2].endsWith("AA") ? "BB" : "AA");
    await expect(decryptToken(`${parts[0]}.${parts[1]}.${flipped}`, envWithPresave)).rejects.toThrow();

    // Fallback to ADMIN_SESSION_SECRET works when PRESAVE_TOKEN_SECRET is absent
    const fallbackEnc = await encryptToken("tok_fallback", envFallback);
    expect(await decryptToken(fallbackEnc, envFallback)).toBe("tok_fallback");
  });

  it("extracts Spotify track IDs from URIs and URLs while rejecting non-track links", () => {
    expect(extractSpotifyTrackId("spotify:track:4cOdK2wGLETKBW3PvgPWqT")).toBe("4cOdK2wGLETKBW3PvgPWqT");
    expect(extractSpotifyTrackId("spotify://track/4cOdK2wGLETKBW3PvgPWqT?context=spotify:playlist:abc")).toBe("4cOdK2wGLETKBW3PvgPWqT");
    expect(extractSpotifyTrackId("https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT?si=abcdef123")).toBe("4cOdK2wGLETKBW3PvgPWqT");
    expect(extractSpotifyTrackId("https://open.spotify.com/intl-es/track/4cOdK2wGLETKBW3PvgPWqT")).toBe("4cOdK2wGLETKBW3PvgPWqT");

    expect(extractSpotifyTrackId("spotify:album:4cOdK2wGLETKBW3PvgPWqT")).toBeNull();
    expect(extractSpotifyTrackId("https://open.spotify.com/album/4cOdK2wGLETKBW3PvgPWqT")).toBeNull();
    expect(extractSpotifyTrackId("https://evil.example.com/track/4cOdK2wGLETKBW3PvgPWqT")).toBeNull();
    expect(extractSpotifyTrackId("spotify:track:short")).toBeNull();
    expect(extractSpotifyTrackId("")).toBeNull();
    expect(extractSpotifyTrackId(null)).toBeNull();
  });
});

describe("Spotify OAuth pre-save routes and admin pre-save analytics", () => {
  it("returns 503 when SPOTIFY_CLIENT_ID is unconfigured", async () => {
    configureEnv({ SPOTIFY_CLIENT_ID: "" });
    const req = new Request("https://links.example.com/api/presave/spotify/start?slug=demo-track");
    const { ctx } = makeApiContext(req);

    const res = await handlePresaveStart(ctx);
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain("not configured");
  });

  it("runs full OAuth start -> callback -> DB upsert -> high-EMQ CAPI -> admin presaves analytics", async () => {
    const { env, raw, queuedMessages } = configureEnv();

    const track = await upsertTrackFromImport(env, {
      provider: "manual",
      sourceUrl: "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT",
      isrc: "USABC2600001",
      title: "Neon Horizon",
      artistName: "Synthwave Kid",
      releaseAt: "2028-05-01T00:00:00.000Z",
      destinations: { spotify: "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT" }
    });

    const link = await createLink(env, {
      linkName: "Neon Horizon Pre-Save",
      slug: "neon-horizon",
      trackId: track.id,
      mode: "presave",
      status: "published",
      destinations: { spotify: "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT" }
    });

    // 1. Start OAuth flow
    const startReq = new Request("https://links.example.com/api/presave/spotify/start?slug=neon-horizon");
    const startRes = await handlePresaveStart(makeApiContext(startReq).ctx);
    expect(startRes.status).toBe(302);

    const location = startRes.headers.get("location");
    expect(location).toBeTruthy();
    const authUrl = new URL(location!);
    expect(authUrl.origin + authUrl.pathname).toBe("https://accounts.spotify.com/authorize");
    expect(authUrl.searchParams.get("scope")).toBe(SPOTIFY_PRESAVE_SCOPES);
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");

    const setCookie = startRes.headers.get("set-cookie");
    expect(setCookie).toBeTruthy();
    expect(setCookie).toContain(`${PRESAVE_STATE_COOKIE}=`);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Path=/api/presave");
    const state = authUrl.searchParams.get("state")!;
    const cookiePair = setCookie!.split(";")[0];

    // 2. Callback with mocked Spotify token + profile endpoints (premium user)
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://accounts.spotify.com/api/token") {
        return new Response(
          JSON.stringify({
            access_token: "sp_access_premium_1",
            refresh_token: "sp_refresh_premium_1",
            expires_in: 3600,
            token_type: "Bearer"
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url === "https://api.spotify.com/v1/me") {
        return new Response(
          JSON.stringify({
            id: "spotify_user_42",
            email: "Superfan@Example.com",
            country: "US",
            product: "premium"
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    const cbReq = new Request(
      `https://links.example.com/api/presave/spotify/callback?code=auth_code_xyz&state=${encodeURIComponent(state)}`,
      {
        headers: {
          cookie: `${cookiePair}; _dg_vid=dg.1700000000.12345; _fbp=fb.1.1700000000.99999`,
          "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148"
        }
      }
    );
    const cbCtx = makeApiContext(cbReq);
    const cbRes = await handlePresaveCallback(cbCtx.ctx);
    await cbCtx.flush();

    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.get("location")).toBe("https://links.example.com/neon-horizon?presaved=1&tier=premium");

    // Verify presave_authorizations row
    const authRow = raw
      .prepare("SELECT * FROM presave_authorizations WHERE link_id = ?")
      .get(link.id) as Record<string, unknown>;
    expect(authRow).toBeTruthy();
    expect(authRow.provider).toBe("spotify");
    expect(authRow.provider_user_hash).toBe(await sha256Hex("spotify_user_42"));
    expect(authRow.email_hash).toBe(await sha256Hex("superfan@example.com"));
    expect(authRow.account_country).toBe("US");
    expect(authRow.product_tier).toBe("premium");
    expect(authRow.status).toBe("authorized");
    expect(await decryptToken(String(authRow.access_token_enc), env)).toBe("sp_access_premium_1");
    expect(await decryptToken(String(authRow.refresh_token_enc), env)).toBe("sp_refresh_premium_1");

    // Verify metric_events and daily_metrics
    const metricRow = raw
      .prepare("SELECT kind, platform, qualified FROM metric_events WHERE link_id = ? AND kind = 'presave'")
      .get(link.id) as { kind: string; platform: string; qualified: number };
    expect(metricRow).toEqual({ kind: "presave", platform: "spotify", qualified: 1 });

    const dailyRow = raw
      .prepare("SELECT presaves FROM daily_metrics WHERE link_id = ? AND platform = 'spotify'")
      .get(link.id) as { presaves: number };
    expect(dailyRow.presaves).toBe(1);

    // Verify high-EMQ Meta CAPI event queued with hashed email & 3x premium value (base=2 -> 6)
    expect(queuedMessages).toHaveLength(1);
    expect(queuedMessages[0].kind).toBe("presave");
    expect(queuedMessages[0].event.eventName).toBe("Lead");
    expect(queuedMessages[0].event.hashedEmail).toBe(await sha256Hex("superfan@example.com"));
    expect(queuedMessages[0].event.hashedCountry).toBe(await sha256Hex("us"));
    expect(queuedMessages[0].event.value).toBe(6);
    expect(queuedMessages[0].event.currency).toBe("USD");

    // Add a couple more rows directly to exercise admin analytics aggregation
    raw
      .prepare(
        `INSERT INTO presave_authorizations (id, link_id, provider, provider_user_hash, account_country, product_tier, status)
         VALUES
           ('psv_2', ?, 'spotify', 'hash_user_2', 'US', 'free', 'saved'),
           ('psv_3', ?, 'spotify', 'hash_user_3', 'GB', 'premium', 'saved'),
           ('psv_4', ?, 'spotify', 'hash_user_4', 'GB', 'open', 'failed')`
      )
      .run(link.id, link.id, link.id);

    // Verify requireAdmin guard blocks unauthorized requests
    const authSpy = vi.spyOn(runtime, "requireAdmin").mockResolvedValueOnce(new Response("Not found", { status: 404 }));
    const unauthRes = await handleAdminLinkPresaves(
      makeApiContext(new Request(`https://links.example.com/api/admin/links/${link.id}/presaves`), { id: link.id }).ctx
    );
    expect(authSpy).toHaveBeenCalledOnce();
    expect(unauthRes.status).toBe(404);
    authSpy.mockRestore();

    // Authenticated admin request returns accurate summary & country breakdown
    const adminRes = await handleAdminLinkPresaves(
      makeApiContext(
        new Request(`https://links.example.com/api/admin/links/${link.id}/presaves`, {
          headers: { authorization: "Bearer admin_bearer_tok" }
        }),
        { id: link.id }
      ).ctx
    );
    expect(adminRes.status).toBe(200);
    const analytics = (await adminRes.json()) as {
      total: number;
      saved: number;
      pending: number;
      failed: number;
      premiumCount: number;
      freeCount: number;
      premiumShare: number;
      byCountry: Array<{ country: string; count: number; premiumCount: number }>;
    };

    expect(analytics).toEqual({
      total: 4,
      saved: 2,
      pending: 1,
      failed: 1,
      premiumCount: 2,
      freeCount: 2,
      premiumShare: 0.5,
      byCountry: [
        { country: "GB", count: 2, premiumCount: 1 },
        { country: "US", count: 2, premiumCount: 1 }
      ]
    });
  });

  it("rejects callback requests with mismatched state", async () => {
    const { env } = configureEnv();
    const cookie = await createPresaveStateCookieHeader(
      {
        state: "expected_state",
        codeVerifier: "verifier",
        slug: "neon-horizon",
        linkId: "lnk_1",
        exp: Math.floor(Date.now() / 1000) + 600
      },
      env,
      true
    );

    const req = new Request(
      "https://links.example.com/api/presave/spotify/callback?code=abc&state=wrong_state",
      { headers: { cookie: cookie.split(";")[0] } }
    );
    const res = await handlePresaveCallback(makeApiContext(req).ctx);
    expect(res.status).toBe(400);
  });
});

describe("fulfillDuePresaves scheduled fulfillment", () => {
  it("safely no-ops when SPOTIFY_CLIENT_ID is unset", async () => {
    const { env } = configureEnv({ SPOTIFY_CLIENT_ID: "" });
    const result = await fulfillDuePresaves(env);
    expect(result).toEqual({ checked: 0, saved: 0, failed: 0 });
  });

  it("fulfills due presaves, marks 401/403 as failed, keeps transient errors and future releases pending", async () => {
    const { env, raw } = configureEnv();

    const dueTrack = await upsertTrackFromImport(env, {
      provider: "manual",
      sourceUrl: "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT",
      title: "Released Single",
      artistName: "Artist One",
      releaseAt: "2026-01-01T00:00:00.000Z",
      destinations: { spotify: "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT" }
    });
    const dueLink = await createLink(env, {
      linkName: "Due Link",
      slug: "due-link",
      trackId: dueTrack.id,
      mode: "presave",
      status: "published",
      releaseAt: "2026-01-01T00:00:00.000Z",
      destinations: { spotify: "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT" }
    });

    const liveTrack = await upsertTrackFromImport(env, {
      provider: "manual",
      sourceUrl: "https://example.com/live",
      title: "Live Single",
      artistName: "Artist Two",
      destinations: {}
    });
    const liveLink = await createLink(env, {
      linkName: "Live Link",
      slug: "live-link",
      trackId: liveTrack.id,
      mode: "live",
      status: "published",
      destinations: {}
    });
    // Set spotify_track_uri directly on live link (tests URI resolution without destination row)
    raw
      .prepare("UPDATE links SET spotify_track_uri = ? WHERE id = ?")
      .run("spotify:track:7ouMYWpwJ422jRcDASZB7P", liveLink.id);

    const futureTrack = await upsertTrackFromImport(env, {
      provider: "manual",
      sourceUrl: "https://open.spotify.com/track/11dFghVXANMlKmJXsNCbNl",
      title: "Future Single",
      artistName: "Artist Three",
      releaseAt: "2030-01-01T00:00:00.000Z",
      destinations: { spotify: "https://open.spotify.com/track/11dFghVXANMlKmJXsNCbNl" }
    });
    const futureLink = await createLink(env, {
      linkName: "Future Link",
      slug: "future-link",
      trackId: futureTrack.id,
      mode: "presave",
      status: "published",
      releaseAt: "2030-01-01T00:00:00.000Z",
      destinations: { spotify: "https://open.spotify.com/track/11dFghVXANMlKmJXsNCbNl" }
    });

    const [rtOk, rtLive, rtRevoked, rtTransient, rtFuture] = await Promise.all([
      encryptToken("rt_ok", env),
      encryptToken("rt_live", env),
      encryptToken("rt_revoked", env),
      encryptToken("rt_transient", env),
      encryptToken("rt_future", env)
    ]);

    const insertAuth = raw.prepare(
      `INSERT INTO presave_authorizations (
         id, link_id, provider, provider_user_hash, refresh_token_enc, status
       ) VALUES (?, ?, 'spotify', ?, ?, 'authorized')`
    );
    insertAuth.run("psv_ok", dueLink.id, "u_ok", rtOk);
    insertAuth.run("psv_live", liveLink.id, "u_live", rtLive);
    insertAuth.run("psv_revoked", dueLink.id, "u_revoked", rtRevoked);
    insertAuth.run("psv_transient", dueLink.id, "u_transient", rtTransient);
    insertAuth.run("psv_future", futureLink.id, "u_future", rtFuture);

    const savedCalls: Array<{ token: string; url: string }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://accounts.spotify.com/api/token") {
        const params = new URLSearchParams(String(init?.body ?? ""));
        const rt = params.get("refresh_token");
        if (rt === "rt_revoked") {
          return new Response(JSON.stringify({ error: "invalid_grant", error_description: "Refresh token revoked" }), {
            status: 400
          });
        }
        return new Response(
          JSON.stringify({
            access_token: `access_for_${rt}`,
            refresh_token: rt === "rt_ok" ? "rt_ok_rotated" : undefined,
            expires_in: 3600
          }),
          { status: 200 }
        );
      }

      if (url.startsWith("https://api.spotify.com/v1/me/tracks")) {
        const auth = new Headers(init?.headers).get("authorization") ?? "";
        const token = auth.replace(/^Bearer\s+/i, "");
        savedCalls.push({ token, url });
        if (token === "access_for_rt_transient") {
          return new Response("Service Unavailable", { status: 503 });
        }
        return new Response(null, { status: 200 });
      }

      throw new Error(`Unexpected URL: ${url}`);
    };

    const now = new Date("2027-01-02T12:00:00.000Z");
    const result = await fulfillDuePresaves(env, { fetchImpl: mockFetch, now });

    expect(result).toEqual({ checked: 4, saved: 2, failed: 1 });
    expect(savedCalls).toHaveLength(3);
    expect(savedCalls).toEqual(
      expect.arrayContaining([
        {
          token: "access_for_rt_ok",
          url: "https://api.spotify.com/v1/me/tracks?ids=4cOdK2wGLETKBW3PvgPWqT"
        },
        {
          token: "access_for_rt_live",
          url: "https://api.spotify.com/v1/me/tracks?ids=7ouMYWpwJ422jRcDASZB7P"
        },
        {
          token: "access_for_rt_transient",
          url: "https://api.spotify.com/v1/me/tracks?ids=4cOdK2wGLETKBW3PvgPWqT"
        }
      ])
    );

    const rows = raw
      .prepare("SELECT id, status, saved_at, refresh_token_enc FROM presave_authorizations ORDER BY id")
      .all() as Array<{ id: string; status: string; saved_at: string | null; refresh_token_enc: string }>;
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));

    expect(byId.psv_ok.status).toBe("saved");
    expect(byId.psv_ok.saved_at).toBe(now.toISOString());
    expect(await decryptToken(byId.psv_ok.refresh_token_enc, env)).toBe("rt_ok_rotated");

    expect(byId.psv_live.status).toBe("saved");
    expect(byId.psv_live.saved_at).toBe(now.toISOString());

    expect(byId.psv_revoked.status).toBe("failed");
    expect(byId.psv_revoked.saved_at).toBeNull();

    // Transient 503 stays authorized for retry
    expect(byId.psv_transient.status).toBe("authorized");
    // Future release stays untouched
    expect(byId.psv_future.status).toBe("authorized");
  });
});

describe("Closed-loop DSP stream reports ingestion and query API", () => {
  it("ingests JSON reports, raw text/csv, and JSON-wrapped CSV with idempotent upsert and aggregation", async () => {
    configureEnv();
    const today = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);

    // 1. Auth guard check (POST & GET enforce requireAdmin)
    const authSpy = vi.spyOn(runtime, "requireAdmin").mockResolvedValueOnce(new Response("Not found", { status: 404 }));
    const blockedRes = await handlePostStreamReports(
      makeApiContext(
        new Request("https://links.example.com/api/admin/stream-reports", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ reports: [] })
        })
      ).ctx
    );
    expect(authSpy).toHaveBeenCalledOnce();
    expect(blockedRes.status).toBe(404);
    authSpy.mockRestore();

    // 2. JSON { reports } ingestion
    const jsonRes = await handlePostStreamReports(
      makeApiContext(
        new Request("https://links.example.com/api/admin/stream-reports", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer admin_bearer_tok"
          },
          body: JSON.stringify({
            reports: [
              {
                day: yesterday,
                isrc: "us-abc-26-00001",
                upc: "198000000001",
                releaseKey: "rel_neon",
                country: "us",
                city: "Los Angeles",
                platform: "Spotify",
                streams: 1200,
                saves: 150,
                listeners: 800,
                estimatedRevenueUsd: 4.56
              },
              {
                day: "not-a-date",
                isrc: "USABC2600001",
                streams: 50
              }
            ]
          })
        })
      ).ctx
    );
    expect(jsonRes.status).toBe(200);
    expect(await jsonRes.json()).toEqual({ imported: 1, skipped: 1 });

    // 3. Raw text/csv ingestion (TooLost / Spotify for Artists / Apple Music style columns + upsert update)
    const csvPayload = [
      "Date,ISRC,Country,Region,City,Store,Streams,Saves,Listeners,Royalties",
      `${yesterday},USABC2600001,US,California,"Los Angeles",Spotify,"1,500",190,950,$5.70`,
      `${today},USABC2600001,GB,England,London,"Apple Music",600,80,410,$4.20`,
      `bad_date,USABC2600001,DE,Berlin,Berlin,Spotify,100,10,50,$0.30`
    ].join("\r\n");

    const csvRes = await handlePostStreamReports(
      makeApiContext(
        new Request("https://links.example.com/api/admin/stream-reports", {
          method: "POST",
          headers: {
            "content-type": "text/csv; charset=utf-8",
            authorization: "Bearer admin_bearer_tok"
          },
          body: csvPayload
        })
      ).ctx
    );
    expect(csvRes.status).toBe(200);
    expect(await csvRes.json()).toEqual({ imported: 2, skipped: 1 });

    // 4. JSON { csv, defaultIsrc, defaultPlatform } ingestion
    const wrappedCsvRes = await handlePostStreamReports(
      makeApiContext(
        new Request("https://links.example.com/api/admin/stream-reports", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer admin_bearer_tok"
          },
          body: JSON.stringify({
            defaultIsrc: "USABC2600001",
            defaultPlatform: "spotify",
            csv: `day,country,city,streams,saves,listeners,revenue\n${today},US,New York,400,55,300,1.52\n`
          })
        })
      ).ctx
    );
    expect(wrappedCsvRes.status).toBe(200);
    expect(await wrappedCsvRes.json()).toEqual({ imported: 1, skipped: 0 });

    // 5. GET /api/admin/stream-reports?isrc=USABC2600001&days=30
    const getRes = await handleGetStreamReports(
      makeApiContext(
        new Request("https://links.example.com/api/admin/stream-reports?isrc=USABC2600001&days=30", {
          headers: { authorization: "Bearer admin_bearer_tok" }
        })
      ).ctx
    );
    expect(getRes.status).toBe(200);
    const report = (await getRes.json()) as {
      days: number;
      isrc: string;
      totals: { streams: number; saves: number; listeners: number; estimatedRevenueUsd: number };
      byDay: Array<{ day: string; streams: number; saves: number; listeners: number; estimatedRevenueUsd: number }>;
      byCountry: Array<{ country: string; streams: number; saves: number; listeners: number; estimatedRevenueUsd: number }>;
      rows: Array<{ day: string; country: string; city: string; platform: string; streams: number; upc: string; releaseKey: string }>;
    };

    expect(report.days).toBe(30);
    expect(report.isrc).toBe("USABC2600001");
    // Upserted LA row (1500) + NY row (400) + London row (600) = 2500 total streams
    expect(report.totals).toEqual({
      streams: 2500,
      saves: 325,
      listeners: 1660,
      estimatedRevenueUsd: 11.42
    });
    expect(report.byCountry).toEqual([
      { country: "US", streams: 1900, saves: 245, listeners: 1250, estimatedRevenueUsd: 7.22 },
      { country: "GB", streams: 600, saves: 80, listeners: 410, estimatedRevenueUsd: 4.2 }
    ]);
    expect(report.byDay).toEqual([
      { day: yesterday, streams: 1500, saves: 190, listeners: 950, estimatedRevenueUsd: 5.7 },
      { day: today, streams: 1000, saves: 135, listeners: 710, estimatedRevenueUsd: 5.72 }
    ]);
    // Verify upsert preserved upc & releaseKey from initial JSON insert on the LA row
    const laRow = report.rows.find((r) => r.city === "Los Angeles");
    expect(laRow?.upc).toBe("198000000001");
    expect(laRow?.releaseKey).toBe("rel_neon");
    expect(laRow?.streams).toBe(1500);
  });
});

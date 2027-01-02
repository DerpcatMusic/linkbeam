import { isBot } from "@lib/bots";
import { effectiveLinkMode } from "@lib/effective-mode";
import type { RuntimeEnv } from "@lib/runtime";
import { getMetaConversionValue, getMetaCurrency } from "@lib/settings";
import {
  claimMetaEvent,
  clientIpFromRequest,
  deviceHintsFromRequest,
  hashedGeoFromRequest,
  resolveTrackingCookies,
  sendMetaBatch,
  sha256Hex,
  type ConversionQueueMessage,
  type QueuedMetaEvent,
  type ResolvedTrackingCookies
} from "@lib/tracking";
import type { SmartLink } from "@lib/types";

export const SPOTIFY_PRESAVE_SCOPES = "user-library-modify user-read-private user-read-email";
export const PRESAVE_STATE_COOKIE = "lb_presave_oauth";
export const PRESAVE_STATE_TTL_SECONDS = 600;

const SPOTIFY_AUTHORIZE_URL = "https://accounts.spotify.com/authorize";
const SPOTIFY_TOKEN_URL = "https://accounts.spotify.com/api/token";
const SPOTIFY_PROFILE_URL = "https://api.spotify.com/v1/me";
const SPOTIFY_ME_TRACKS_URL = "https://api.spotify.com/v1/me/tracks";
const SPOTIFY_ID_PATTERN = /^[A-Za-z0-9]{10,64}$/;
const TOKEN_CIPHER_VERSION = "v1";
const AES_GCM_IV_BYTES = 12;
const PREMIUM_CAPI_VALUE_MULTIPLIER = 3;

export type SpotifyProductTier = "premium" | "free" | "open" | "unknown";

export type PresaveSecretEnv = Pick<RuntimeEnv, "PRESAVE_TOKEN_SECRET" | "ADMIN_SESSION_SECRET">;

export interface SpotifyUserProfile {
  id: string;
  email: string | null;
  country: string | null;
  product: SpotifyProductTier;
}

export interface SpotifyTokenResponse {
  accessToken: string;
  refreshToken?: string;
  expiresIn: number;
  scope?: string;
  tokenType?: string;
}

export interface PresaveStatePayload {
  state: string;
  codeVerifier: string;
  slug: string;
  linkId: string;
  exp: number;
}

export interface FulfillPresavesResult {
  checked: number;
  saved: number;
  failed: number;
}

export class SpotifyApiError extends Error {
  readonly status: number;
  readonly errorCode?: string;
  readonly responseBody?: string;

  constructor(message: string, status: number, options?: { errorCode?: string; responseBody?: string }) {
    super(message);
    this.name = "SpotifyApiError";
    this.status = status;
    this.errorCode = options?.errorCode;
    this.responseBody = options?.responseBody;
  }

  get isPermanentAuthFailure(): boolean {
    return this.status === 401 || this.status === 403 || (this.status === 400 && this.errorCode === "invalid_grant");
  }
}

export function getPresaveTokenSecret(env: PresaveSecretEnv): string | null {
  const secret = env.PRESAVE_TOKEN_SECRET?.trim() || env.ADMIN_SESSION_SECRET?.trim();
  return secret || null;
}

function resolveSecret(secretOrEnv: string | PresaveSecretEnv): string {
  const secret = typeof secretOrEnv === "string"
    ? secretOrEnv.trim()
    : getPresaveTokenSecret(secretOrEnv) ?? "";
  if (!secret) {
    throw new Error("PRESAVE_TOKEN_SECRET or ADMIN_SESSION_SECRET must be configured.");
  }
  return secret;
}

export async function generatePkcePair(): Promise<{ codeVerifier: string; codeChallenge: string }> {
  const bytes = new Uint8Array(48);
  crypto.getRandomValues(bytes);
  const codeVerifier = toBase64Url(bytes);
  const codeChallenge = await computePkceChallenge(codeVerifier);
  return { codeVerifier, codeChallenge };
}

export async function computePkceChallenge(codeVerifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(codeVerifier));
  return toBase64Url(new Uint8Array(digest));
}

export function generateOAuthState(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

export async function signPresaveState(payload: PresaveStatePayload, secretOrEnv: string | PresaveSecretEnv): Promise<string> {
  const secret = resolveSecret(secretOrEnv);
  const encodedPayload = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const signature = await hmacSign(encodedPayload, secret);
  return `${encodedPayload}.${signature}`;
}

export async function verifyPresaveState(
  token: string,
  secretOrEnv: string | PresaveSecretEnv,
  expectedState?: string,
  nowSeconds = Math.floor(Date.now() / 1000)
): Promise<PresaveStatePayload | null> {
  const secret = resolveSecret(secretOrEnv);
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [encodedPayload, signature] = parts;

  const expectedSignature = await hmacSign(encodedPayload, secret);
  if (!constantTimeEqual(signature, expectedSignature)) return null;

  let parsed: unknown;
  try {
    const json = new TextDecoder().decode(fromBase64Url(encodedPayload));
    parsed = JSON.parse(json);
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== "object") return null;
  const candidate = parsed as Partial<PresaveStatePayload>;
  if (
    typeof candidate.state !== "string" ||
    typeof candidate.codeVerifier !== "string" ||
    typeof candidate.slug !== "string" ||
    typeof candidate.linkId !== "string" ||
    typeof candidate.exp !== "number" ||
    !Number.isFinite(candidate.exp)
  ) {
    return null;
  }

  if (candidate.exp <= nowSeconds) return null;
  if (expectedState !== undefined && !constantTimeEqual(candidate.state, expectedState)) {
    return null;
  }

  return {
    state: candidate.state,
    codeVerifier: candidate.codeVerifier,
    slug: candidate.slug,
    linkId: candidate.linkId,
    exp: candidate.exp
  };
}

export async function createPresaveStateCookieHeader(
  payload: PresaveStatePayload,
  secretOrEnv: string | PresaveSecretEnv,
  isHttps: boolean
): Promise<string> {
  const signed = await signPresaveState(payload, secretOrEnv);
  return `${PRESAVE_STATE_COOKIE}=${encodeURIComponent(signed)}; HttpOnly; SameSite=Lax; Path=/api/presave; Max-Age=${PRESAVE_STATE_TTL_SECONDS}${isHttps ? "; Secure" : ""}`;
}

export function clearPresaveStateCookieHeader(isHttps: boolean): string {
  return `${PRESAVE_STATE_COOKIE}=; HttpOnly; SameSite=Lax; Path=/api/presave; Max-Age=0${isHttps ? "; Secure" : ""}`;
}

export async function readPresaveStateCookie(
  request: Request,
  secretOrEnv: string | PresaveSecretEnv,
  expectedState?: string
): Promise<PresaveStatePayload | null> {
  const cookies = parseCookieHeader(request.headers.get("cookie") ?? "");
  const raw = cookies[PRESAVE_STATE_COOKIE];
  if (!raw) return null;
  return verifyPresaveState(raw, secretOrEnv, expectedState);
}

export async function encryptToken(plaintext: string, secretOrEnv: string | PresaveSecretEnv): Promise<string> {
  const secret = resolveSecret(secretOrEnv);
  const key = await importAesKey(secret, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(AES_GCM_IV_BYTES));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(plaintext)
  );
  return `${TOKEN_CIPHER_VERSION}.${toBase64Url(iv)}.${toBase64Url(new Uint8Array(encrypted))}`;
}

export async function decryptToken(ciphertext: string, secretOrEnv: string | PresaveSecretEnv): Promise<string> {
  const secret = resolveSecret(secretOrEnv);
  const parts = ciphertext.split(".");
  if (parts.length !== 3 || parts[0] !== TOKEN_CIPHER_VERSION || !parts[1] || !parts[2]) {
    throw new Error("Invalid encrypted token format.");
  }

  const iv = fromBase64Url(parts[1]);
  const data = fromBase64Url(parts[2]);
  if (iv.byteLength !== AES_GCM_IV_BYTES || data.byteLength === 0) {
    throw new Error("Invalid encrypted token payload.");
  }

  const key = await importAesKey(secret, ["decrypt"]);
  const decrypted = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: iv as Uint8Array<ArrayBuffer> },
    key,
    data as Uint8Array<ArrayBuffer>
  );
  return new TextDecoder().decode(decrypted);
}

export function buildSpotifyPresaveAuthUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}): string {
  const url = new URL(SPOTIFY_AUTHORIZE_URL);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("scope", SPOTIFY_PRESAVE_SCOPES);
  url.searchParams.set("state", params.state);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("code_challenge", params.codeChallenge);
  return url.toString();
}

export async function exchangeSpotifyAuthorizationCode(
  params: {
    clientId: string;
    clientSecret?: string;
    code: string;
    redirectUri: string;
    codeVerifier: string;
  },
  fetchImpl: typeof fetch = fetch
): Promise<SpotifyTokenResponse> {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code: params.code,
    redirect_uri: params.redirectUri,
    client_id: params.clientId,
    code_verifier: params.codeVerifier
  });
  if (params.clientSecret?.trim()) {
    body.set("client_secret", params.clientSecret.trim());
  }

  const response = await fetchImpl(SPOTIFY_TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: body.toString()
  });

  return parseSpotifyTokenResponse(response, "Spotify token exchange failed");
}

export async function fetchSpotifyUserProfile(
  accessToken: string,
  fetchImpl: typeof fetch = fetch
): Promise<SpotifyUserProfile> {
  const response = await fetchImpl(SPOTIFY_PROFILE_URL, {
    method: "GET",
    headers: {
      authorization: `Bearer ${accessToken}`,
      accept: "application/json"
    }
  });

  const text = await response.text();
  if (!response.ok) {
    throw createSpotifyApiError("Spotify profile fetch failed", response.status, text);
  }

  const data = JSON.parse(text) as {
    id?: string;
    email?: string | null;
    country?: string | null;
    product?: string | null;
  };

  if (!data.id || typeof data.id !== "string") {
    throw new Error("Spotify user profile response is missing user id.");
  }

  const rawProduct = data.product?.trim().toLowerCase();
  const product: SpotifyProductTier =
    rawProduct === "premium" || rawProduct === "free" || rawProduct === "open"
      ? rawProduct
      : "unknown";

  const rawCountry = data.country?.trim().toUpperCase();
  const country = rawCountry && /^[A-Z]{2}$/.test(rawCountry) ? rawCountry : null;
  const email = data.email?.trim().toLowerCase() || null;

  return {
    id: data.id,
    email,
    country,
    product
  };
}

export async function refreshSpotifyAccessToken(
  params: {
    clientId: string;
    clientSecret?: string;
    refreshToken: string;
  },
  fetchImpl: typeof fetch = fetch
): Promise<SpotifyTokenResponse> {
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: params.refreshToken,
    client_id: params.clientId
  });
  if (params.clientSecret?.trim()) {
    body.set("client_secret", params.clientSecret.trim());
  }

  const response = await fetchImpl(SPOTIFY_TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: body.toString()
  });

  return parseSpotifyTokenResponse(response, "Spotify token refresh failed");
}

export async function saveTrackToSpotifyLibrary(
  accessToken: string,
  trackId: string,
  fetchImpl: typeof fetch = fetch
): Promise<void> {
  const normalizedId = trackId.trim();
  if (!SPOTIFY_ID_PATTERN.test(normalizedId)) {
    throw new Error(`Invalid Spotify track ID: ${trackId}`);
  }

  const url = `${SPOTIFY_ME_TRACKS_URL}?ids=${encodeURIComponent(normalizedId)}`;
  const response = await fetchImpl(url, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${accessToken}`,
      accept: "application/json"
    }
  });

  if (!response.ok) {
    const text = await response.text();
    throw createSpotifyApiError("Spotify library save failed", response.status, text);
  }
}

export function extractSpotifyTrackId(uriOrUrl: string | null | undefined): string | null {
  const value = uriOrUrl?.trim();
  if (!value) return null;

  const uriMatch = value.match(/^spotify:track:([A-Za-z0-9]+)$/i);
  if (uriMatch) {
    return SPOTIFY_ID_PATTERN.test(uriMatch[1]) ? uriMatch[1] : null;
  }

  const appMatch = value.match(/^spotify:\/\/track\/([A-Za-z0-9]+)(?:[/?#].*)?$/i);
  if (appMatch) {
    return SPOTIFY_ID_PATTERN.test(appMatch[1]) ? appMatch[1] : null;
  }

  try {
    const parsed = new URL(value);
    if (!/(^|\.)spotify\.com$/i.test(parsed.hostname)) return null;
    const segments = parsed.pathname.split("/").filter(Boolean);
    const trackIdx = segments.findIndex((seg) => seg.toLowerCase() === "track");
    if (trackIdx === -1) return null;
    const id = segments[trackIdx + 1];
    return id && SPOTIFY_ID_PATTERN.test(id) ? id : null;
  } catch {
    return null;
  }
}

export async function queuePresaveMetaEvent(
  env: RuntimeEnv,
  request: Request,
  link: SmartLink,
  options: {
    eventId: string;
    cookies?: ResolvedTrackingCookies;
    emailHash?: string;
    accountCountry?: string;
    productTier: SpotifyProductTier;
    eventName?: "Lead" | "Subscribe";
    testEventCode?: string;
  }
): Promise<void> {
  if (isBot(request)) return;

  const url = new URL(request.url);
  const cookies = options.cookies ?? resolveTrackingCookies(request);
  const linkType = effectiveLinkMode(link) === "presave" ? "pre_release" : "post_release";
  const baseValue = getMetaConversionValue(env);
  const conversionValue = options.productTier === "premium"
    ? Number((baseValue * PREMIUM_CAPI_VALUE_MULTIPLIER).toFixed(2))
    : baseValue;
  const geo = await hashedGeoFromRequest(request);
  const accountCountryNormalized = options.accountCountry?.trim().toLowerCase();
  const fallbackCountryHash = accountCountryNormalized && /^[a-z]{2}$/.test(accountCountryNormalized)
    ? await sha256Hex(accountCountryNormalized)
    : undefined;

  const landingUrl = new URL(`/${link.slug}`, url.origin).toString();
  const payload: QueuedMetaEvent = {
    eventName: options.eventName ?? "Lead",
    eventId: options.eventId,
    eventTime: Math.floor(Date.now() / 1000),
    actionSource: "website",
    eventSourceUrl: landingUrl,
    userAgent: request.headers.get("user-agent") ?? undefined,
    ip: clientIpFromRequest(request),
    referrer: cookies.attribution?.referrer,
    fbp: cookies.fbp,
    fbc: cookies.fbc,
    externalId: cookies.externalId ? await sha256Hex(cookies.externalId) : undefined,
    hashedEmail: options.emailHash || undefined,
    hashedCountry: geo.hashedCountry ?? fallbackCountryHash,
    hashedCity: geo.hashedCity,
    hashedState: geo.hashedState,
    hashedZip: geo.hashedZip,
    attribution: cookies.attribution,
    linkId: link.id,
    slug: link.slug,
    isrc: link.track.isrc ?? undefined,
    trackTitle: link.track.title,
    artistName: link.track.artist_name,
    platform: "spotify",
    device: deviceHintsFromRequest(request),
    action: "pre_save",
    linkType,
    cta: "Pre-Save on Spotify",
    value: conversionValue,
    currency: getMetaCurrency(env)
  };

  if (!await claimMetaEvent(env, payload)) return;

  const conversionQueue = (env as RuntimeEnv & { CONVERSION_EVENTS?: Queue<ConversionQueueMessage> }).CONVERSION_EVENTS;
  if (conversionQueue) {
    try {
      await conversionQueue.send({
        kind: "presave",
        event: payload,
        queuedAt: Date.now(),
        testEventCode: options.testEventCode
      });
    } catch (error) {
      if (env.DB) {
        await env.DB.prepare("DELETE FROM meta_event_claims WHERE claim_key = ?")
          .bind(`${payload.eventName}:${payload.eventId}`)
          .run();
      }
      throw error;
    }
    return;
  }

  await sendMetaBatch(env, [payload], { kind: "presave", testEventCode: options.testEventCode });
}

interface DuePresaveRow {
  id: string;
  link_id: string;
  access_token_enc: string;
  refresh_token_enc: string;
  token_expires_at: string | null;
  link_mode: string;
  effective_release_at: string | null;
  spotify_track_uri: string | null;
  spotify_destination_url: string | null;
}

export async function fulfillDuePresaves(
  env: RuntimeEnv,
  options?: { fetchImpl?: typeof fetch; now?: Date; limit?: number }
): Promise<FulfillPresavesResult> {
  const clientId = env.SPOTIFY_CLIENT_ID?.trim();
  const secret = getPresaveTokenSecret(env);
  if (!env.DB || !clientId || !secret) {
    return { checked: 0, saved: 0, failed: 0 };
  }

  const now = options?.now ?? new Date();
  const nowIso = now.toISOString();
  const limit = Math.max(1, Math.min(options?.limit ?? 100, 500));
  const fetchImpl = options?.fetchImpl ?? fetch;

  const result = await env.DB.prepare(
    `SELECT
       pa.id,
       pa.link_id,
       pa.access_token_enc,
       pa.refresh_token_enc,
       pa.token_expires_at,
       l.mode AS link_mode,
       COALESCE(l.release_at, t.release_at) AS effective_release_at,
       l.spotify_track_uri,
       d.url AS spotify_destination_url
     FROM presave_authorizations pa
     JOIN links l ON l.id = pa.link_id
     LEFT JOIN tracks t ON t.id = l.track_id
     LEFT JOIN destinations d ON d.link_id = l.id AND d.platform = 'spotify'
     WHERE pa.status = 'authorized'
       AND pa.provider = 'spotify'
       AND (
         l.mode = 'live'
         OR (COALESCE(l.release_at, t.release_at) IS NOT NULL AND COALESCE(l.release_at, t.release_at) <= ?)
       )
     ORDER BY pa.created_at ASC, pa.id ASC
     LIMIT ?`
  )
    .bind(nowIso, limit)
    .all<DuePresaveRow>();

  const rows = result.results ?? [];
  let checked = 0;
  let saved = 0;
  let failed = 0;

  for (const row of rows) {
    const isDue =
      row.link_mode === "live" ||
      (row.effective_release_at !== null && new Date(row.effective_release_at).getTime() <= now.getTime());
    if (!isDue) continue;

    const trackId =
      extractSpotifyTrackId(row.spotify_track_uri) ??
      extractSpotifyTrackId(row.spotify_destination_url);
    if (!trackId) continue;

    checked += 1;

    try {
      let accessToken: string;
      let rotatedRefreshEnc: string | null = null;

      if (row.refresh_token_enc) {
        const refreshToken = await decryptToken(row.refresh_token_enc, secret);
        const refreshed = await refreshSpotifyAccessToken(
          {
            clientId,
            clientSecret: env.SPOTIFY_CLIENT_SECRET?.trim(),
            refreshToken
          },
          fetchImpl
        );
        accessToken = refreshed.accessToken;
        if (refreshed.refreshToken) {
          rotatedRefreshEnc = await encryptToken(refreshed.refreshToken, secret);
        }
      } else if (row.access_token_enc) {
        accessToken = await decryptToken(row.access_token_enc, secret);
      } else {
        throw new Error("Pre-save authorization has no stored OAuth tokens.");
      }

      await saveTrackToSpotifyLibrary(accessToken, trackId, fetchImpl);

      await env.DB.prepare(
        `UPDATE presave_authorizations
         SET status = 'saved',
             saved_at = ?,
             refresh_token_enc = COALESCE(?, refresh_token_enc),
             updated_at = ?
         WHERE id = ?`
      )
        .bind(nowIso, rotatedRefreshEnc, nowIso, row.id)
        .run();

      saved += 1;
    } catch (error) {
      const permanentFailure =
        error instanceof SpotifyApiError
          ? error.isPermanentAuthFailure
          : isPermanentLocalError(error);

      if (permanentFailure) {
        await env.DB.prepare(
          `UPDATE presave_authorizations
           SET status = 'failed',
               updated_at = ?
           WHERE id = ?`
        )
          .bind(nowIso, row.id)
          .run();
        failed += 1;
      }
    }
  }

  return { checked, saved, failed };
}

function isPermanentLocalError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "OperationError") return true;
  const msg = error.message;
  return (
    msg.includes("Invalid encrypted token") ||
    msg.includes("no stored OAuth tokens") ||
    msg.includes("Invalid Spotify track ID")
  );
}

async function parseSpotifyTokenResponse(response: Response, prefix: string): Promise<SpotifyTokenResponse> {
  const text = await response.text();
  if (!response.ok) {
    throw createSpotifyApiError(prefix, response.status, text);
  }

  const data = JSON.parse(text) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
    token_type?: string;
  };

  if (!data.access_token || typeof data.access_token !== "string") {
    throw new Error(`${prefix}: missing access_token`);
  }

  return {
    accessToken: data.access_token,
    refreshToken: typeof data.refresh_token === "string" && data.refresh_token ? data.refresh_token : undefined,
    expiresIn: typeof data.expires_in === "number" && Number.isFinite(data.expires_in) ? data.expires_in : 3600,
    scope: data.scope,
    tokenType: data.token_type
  };
}

function createSpotifyApiError(prefix: string, status: number, body: string): SpotifyApiError {
  let errorCode: string | undefined;
  let description: string | undefined;
  try {
    const parsed = JSON.parse(body) as { error?: string | { message?: string }; error_description?: string };
    if (typeof parsed.error === "string") {
      errorCode = parsed.error;
    } else if (parsed.error && typeof parsed.error === "object" && typeof parsed.error.message === "string") {
      description = parsed.error.message;
    }
    if (typeof parsed.error_description === "string") {
      description = parsed.error_description;
    }
  } catch {
    // ignore non-JSON error body
  }

  const detail = description || errorCode || body.slice(0, 200);
  return new SpotifyApiError(`${prefix} (${status}): ${detail}`, status, {
    errorCode,
    responseBody: body
  });
}

async function importAesKey(secret: string, usages: KeyUsage[]): Promise<CryptoKey> {
  const keyMaterial = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  return crypto.subtle.importKey("raw", keyMaterial, { name: "AES-GCM" }, false, usages);
}

async function hmacSign(value: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return toBase64Url(new Uint8Array(sig));
}

function toBase64Url(bytes: Uint8Array): string {
  let raw = "";
  for (const byte of bytes) raw += String.fromCharCode(byte);
  return btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), "=");
  const raw = atob(padded);
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}

function constantTimeEqual(left: string, right: string): boolean {
  const leftBytes = new TextEncoder().encode(left);
  const rightBytes = new TextEncoder().encode(right);
  let diff = leftBytes.length ^ rightBytes.length;
  const length = Math.max(leftBytes.length, rightBytes.length);
  for (let i = 0; i < length; i += 1) {
    diff |= (leftBytes[i] ?? 0) ^ (rightBytes[i] ?? 0);
  }
  return diff === 0;
}

function parseCookieHeader(header: string): Record<string, string> {
  const cookies: Record<string, string> = {};
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) continue;
    const rawKey = trimmed.slice(0, eqIdx).trim();
    const rawVal = trimmed.slice(eqIdx + 1).trim();
    try {
      cookies[decodeURIComponent(rawKey)] = decodeURIComponent(rawVal);
    } catch {
      cookies[rawKey] = rawVal;
    }
  }
  return cookies;
}

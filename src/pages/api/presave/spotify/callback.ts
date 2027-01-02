import type { APIRoute } from "astro";
import { getPublishedLink, incrementDailyMetric } from "@lib/db";
import { badRequest, json, notFound } from "@lib/http";
import { newId } from "@lib/id";
import { recordMetricEvent, visitorHashFromRequest } from "@lib/metrics";
import {
  clearPresaveStateCookieHeader,
  encryptToken,
  exchangeSpotifyAuthorizationCode,
  fetchSpotifyUserProfile,
  getPresaveTokenSecret,
  queuePresaveMetaEvent,
  readPresaveStateCookie
} from "@lib/presave-oauth";
import { defer, getRuntimeEnv, publicBaseUrl } from "@lib/runtime";
import {
  formatTrackingCookieHeaders,
  getMetaCookiesToSet,
  preferredPlatformCookie,
  resolveTrackingCookies,
  sha256Hex
} from "@lib/tracking";

export const GET: APIRoute = async (context) => {
  const env = getRuntimeEnv(context);
  const clientId = env.SPOTIFY_CLIENT_ID?.trim();
  const secret = getPresaveTokenSecret(env);
  if (!clientId || !secret) {
    return json({ error: "Spotify OAuth pre-save is not configured." }, { status: 503 });
  }

  const isHttps = new URL(context.request.url).protocol === "https:";
  const clearCookie = clearPresaveStateCookieHeader(isHttps);
  const code = context.url.searchParams.get("code")?.trim() ?? "";
  const state = context.url.searchParams.get("state")?.trim() ?? "";
  const oauthError = context.url.searchParams.get("error")?.trim() ?? "";

  if (!state) {
    const res = badRequest("Missing OAuth state.");
    res.headers.append("set-cookie", clearCookie);
    return res;
  }

  const statePayload = await readPresaveStateCookie(context.request, secret, state);
  if (!statePayload) {
    const res = badRequest("Invalid or expired OAuth state.");
    res.headers.append("set-cookie", clearCookie);
    return res;
  }

  const baseUrl = publicBaseUrl(env, context.request).replace(/\/+$/, "");

  if (oauthError) {
    const redirect = new URL(`/${statePayload.slug}`, baseUrl);
    redirect.searchParams.set("presave_error", oauthError);
    return new Response(null, {
      status: 302,
      headers: {
        location: redirect.toString(),
        "cache-control": "no-store",
        "set-cookie": clearCookie
      }
    });
  }

  if (!code) {
    const res = badRequest("Missing authorization code.");
    res.headers.append("set-cookie", clearCookie);
    return res;
  }

  const link = await getPublishedLink(env, statePayload.slug);
  if (!link || link.id !== statePayload.linkId) {
    const res = notFound();
    res.headers.append("set-cookie", clearCookie);
    return res;
  }

  const redirectUri = `${baseUrl}/api/presave/spotify/callback`;

  try {
    const tokens = await exchangeSpotifyAuthorizationCode({
      clientId,
      clientSecret: env.SPOTIFY_CLIENT_SECRET?.trim(),
      code,
      redirectUri,
      codeVerifier: statePayload.codeVerifier
    });

    const profile = await fetchSpotifyUserProfile(tokens.accessToken);
    const [providerUserHash, emailHash, accessTokenEnc, refreshTokenEnc] = await Promise.all([
      sha256Hex(profile.id),
      profile.email ? sha256Hex(profile.email) : Promise.resolve(""),
      encryptToken(tokens.accessToken, secret),
      tokens.refreshToken ? encryptToken(tokens.refreshToken, secret) : Promise.resolve("")
    ]);

    const cookiesToSet = [...getMetaCookiesToSet(context.request), preferredPlatformCookie("spotify")];
    const resolvedCookies = resolveTrackingCookies(context.request, cookiesToSet);
    const visitorHash = await visitorHashFromRequest(context.request, resolvedCookies);
    const tokenExpiresAt = new Date(Date.now() + tokens.expiresIn * 1000).toISOString();
    const accountCountry = profile.country ?? "";
    const productTier = profile.product;

    await env.DB.prepare(
      `INSERT INTO presave_authorizations (
         id, link_id, provider, provider_user_hash, email_hash,
         account_country, product_tier, access_token_enc, refresh_token_enc,
         token_expires_at, status, visitor_hash
       )
       VALUES (?, ?, 'spotify', ?, ?, ?, ?, ?, ?, ?, 'authorized', ?)
       ON CONFLICT(link_id, provider, provider_user_hash) DO UPDATE SET
         email_hash = CASE WHEN excluded.email_hash != '' THEN excluded.email_hash ELSE presave_authorizations.email_hash END,
         account_country = CASE WHEN excluded.account_country != '' THEN excluded.account_country ELSE presave_authorizations.account_country END,
         product_tier = excluded.product_tier,
         access_token_enc = excluded.access_token_enc,
         refresh_token_enc = CASE WHEN excluded.refresh_token_enc != '' THEN excluded.refresh_token_enc ELSE presave_authorizations.refresh_token_enc END,
         token_expires_at = excluded.token_expires_at,
         status = CASE WHEN presave_authorizations.status = 'saved' THEN 'saved' ELSE 'authorized' END,
         visitor_hash = CASE WHEN excluded.visitor_hash != '' THEN excluded.visitor_hash ELSE presave_authorizations.visitor_hash END,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
    )
      .bind(
        newId("psv"),
        link.id,
        providerUserHash,
        emailHash,
        accountCountry,
        productTier,
        accessTokenEnc,
        refreshTokenEnc,
        tokenExpiresAt,
        visitorHash
      )
      .run();

    const eventId = `presave_${link.id}_spotify_${providerUserHash.slice(0, 16)}`;

    const recordAndDispatch = async () => {
      const ledger = await recordMetricEvent(env, {
        linkId: link.id,
        kind: "presave",
        platform: "spotify",
        request: context.request,
        cookies: resolvedCookies,
        eventId,
        qualified: true
      });
      if (!ledger.inserted) return;

      await Promise.all([
        incrementDailyMetric(env, link.id, "presaves", "spotify"),
        queuePresaveMetaEvent(env, context.request, link, {
          eventId,
          cookies: resolvedCookies,
          emailHash: emailHash || undefined,
          accountCountry: accountCountry || undefined,
          productTier
        })
      ]);
    };

    defer(context, recordAndDispatch());

    const redirect = new URL(`/${link.slug}`, baseUrl);
    redirect.searchParams.set("presaved", "1");
    redirect.searchParams.set("tier", productTier);

    const headers = new Headers({
      location: redirect.toString(),
      "cache-control": "no-store"
    });
    headers.append("set-cookie", clearCookie);
    for (const cookie of formatTrackingCookieHeaders(context.request, cookiesToSet)) {
      headers.append("set-cookie", cookie);
    }

    return new Response(null, { status: 302, headers });
  } catch (error) {
    console.error("Spotify OAuth pre-save callback failed:", error);
    const redirect = new URL(`/${link.slug}`, baseUrl);
    redirect.searchParams.set("presave_error", "oauth_failed");
    return new Response(null, {
      status: 302,
      headers: {
        location: redirect.toString(),
        "cache-control": "no-store",
        "set-cookie": clearCookie
      }
    });
  }
};

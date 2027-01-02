import type { APIRoute } from "astro";
import { getPublishedLink } from "@lib/db";
import { badRequest, json, notFound } from "@lib/http";
import {
  buildSpotifyPresaveAuthUrl,
  createPresaveStateCookieHeader,
  generateOAuthState,
  generatePkcePair,
  getPresaveTokenSecret,
  PRESAVE_STATE_TTL_SECONDS
} from "@lib/presave-oauth";
import { getRuntimeEnv, publicBaseUrl } from "@lib/runtime";

export const GET: APIRoute = async (context) => {
  const env = getRuntimeEnv(context);
  const slug = context.url.searchParams.get("slug")?.trim() ?? "";
  if (!slug) {
    return badRequest("Missing slug query parameter.");
  }

  const clientId = env.SPOTIFY_CLIENT_ID?.trim();
  const secret = getPresaveTokenSecret(env);
  if (!clientId || !secret) {
    return json({ error: "Spotify OAuth pre-save is not configured." }, { status: 503 });
  }

  const link = await getPublishedLink(env, slug);
  if (!link) return notFound();

  const { codeVerifier, codeChallenge } = await generatePkcePair();
  const state = generateOAuthState();
  const baseUrl = publicBaseUrl(env, context.request).replace(/\/+$/, "");
  const redirectUri = `${baseUrl}/api/presave/spotify/callback`;
  const isHttps = new URL(context.request.url).protocol === "https:";

  const cookieHeader = await createPresaveStateCookieHeader(
    {
      state,
      codeVerifier,
      slug: link.slug,
      linkId: link.id,
      exp: Math.floor(Date.now() / 1000) + PRESAVE_STATE_TTL_SECONDS
    },
    secret,
    isHttps
  );

  const authUrl = buildSpotifyPresaveAuthUrl({
    clientId,
    redirectUri,
    state,
    codeChallenge
  });

  return new Response(null, {
    status: 302,
    headers: {
      location: authUrl,
      "cache-control": "no-store",
      "set-cookie": cookieHeader
    }
  });
};

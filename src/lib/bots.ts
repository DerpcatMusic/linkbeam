// Narrow hygiene bot/crawler regex: intentionally never matches social in-app browsers
// (BytedanceWebview / TikTok, Instagram, FBAN/FBAV, Snapchat, Twitter, Pinterest, LinkedIn)
// or consumer device names like Cubot phones.
const BOT_UA_PATTERNS = [
  /facebookexternalhit/i,
  /whatsapp/i,
  /discordbot/i,
  /twitterbot/i,
  /slackbot/i,
  /telegrambot/i,
  /linkedinbot/i,
  /pinterestbot/i,
  /applebot/i,
  /googlebot/i,
  /bingbot/i,
  /yandexbot/i,
  /duckduckbot/i,
  /baiduspider/i,
  /(?<!cu)bot\b/i,
  /spider/i,
  /crawler/i,
  /headless/i,
  /\bcurl\b/i,
  /\bwget\b/i,
  /python-requests/i,
  /python-urllib/i,
  /go-http-client/i,
  /\baxios\//i,
  /\bnode-fetch\b/i,
  /\bundici\b/i,
  /lighthouse/i,
  /pagespeed/i,
  /gtmetrix/i,
  /pingdom/i,
  /uptimerobot/i
];

const BOT_VERDICTS = new Set(["automated", "likely_automated", "verified_bot"]);
const SCREEN_RES_PATTERN = /^(\d{2,5})x(\d{2,5})$/;

export function isPrefetchRequest(request: Request): boolean {
  const secPurpose = request.headers.get("sec-purpose") ?? "";
  const purpose = request.headers.get("purpose") ?? "";
  const xMoz = request.headers.get("x-moz") ?? "";
  return /(?:prefetch|prerender|preview)/i.test(`${secPurpose} ${purpose} ${xMoz}`);
}

export function isBot(request: Request): boolean {
  if (isPrefetchRequest(request)) return true;

  const cf = (request as Request & { cf?: IncomingRequestCfProperties }).cf;
  const verdict = (cf?.botManagement as { verdict?: string } | undefined)?.verdict;
  if (verdict && BOT_VERDICTS.has(verdict)) return true;

  const ua = request.headers.get("user-agent")?.trim() ?? "";
  if (!ua) return false;
  return BOT_UA_PATTERNS.some((pattern) => pattern.test(ua));
}

export function hasValidScreenTelemetry(request: Request): boolean {
  const raw = new URL(request.url).searchParams.get("sr")?.trim() ?? "";
  const match = SCREEN_RES_PATTERN.exec(raw);
  if (!match) return false;
  const width = Number(match[1]);
  const height = Number(match[2]);
  return width >= 100 && width <= 16384 && height >= 100 && height <= 16384;
}

/**
 * Qualification gate for outbound streaming clicks:
 * Always redirect every GET, but count metrics and send Meta CAPI only for proven
 * human taps (GET + non-empty UA + non-bot/non-prefetch + valid client-side `sr` telemetry).
 */
export function isQualifiedTap(request: Request): boolean {
  if (request.method !== "GET") return false;
  const ua = request.headers.get("user-agent")?.trim() ?? "";
  if (!ua) return false;
  if (isBot(request)) return false;
  return hasValidScreenTelemetry(request);
}

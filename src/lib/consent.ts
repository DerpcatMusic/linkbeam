export const CONSENT_COOKIE_NAME = "_dg_consent";

export type ConsentCookieValue = "granted" | "denied" | null;

export interface ConsentState {
  isEu: boolean;
  gpc: boolean;
  cookieValue: ConsentCookieValue;
  hasExplicitChoice: boolean;
  allowPersistentCookies: boolean;
  allowAdDispatch: boolean;
  metaLdu: boolean;
}

interface CfEuField {
  isEUCountry?: string | number | boolean;
}

function readConsentCookie(request: Request): ConsentCookieValue {
  const header = request.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const name = trimmed.slice(0, eq).trim();
    if (name !== CONSENT_COOKIE_NAME) continue;
    const raw = trimmed.slice(eq + 1).trim().toLowerCase();
    if (raw === "granted" || raw === "denied") return raw;
  }
  return null;
}

export function resolveConsent(request: Request): ConsentState {
  const cf = (request as Request & { cf?: CfEuField }).cf;
  const isEu = cf?.isEUCountry === "1" || cf?.isEUCountry === 1 || cf?.isEUCountry === true;
  const gpc = request.headers.get("sec-gpc")?.trim() === "1";
  const cookieValue = readConsentCookie(request);
  const hasExplicitChoice = cookieValue === "granted" || cookieValue === "denied";

  if (gpc) {
    return {
      isEu,
      gpc: true,
      cookieValue,
      hasExplicitChoice,
      allowPersistentCookies: false,
      allowAdDispatch: false,
      metaLdu: true
    };
  }

  if (cookieValue === "denied") {
    return {
      isEu,
      gpc: false,
      cookieValue,
      hasExplicitChoice: true,
      allowPersistentCookies: false,
      allowAdDispatch: false,
      metaLdu: true
    };
  }

  if (isEu && cookieValue !== "granted") {
    return {
      isEu: true,
      gpc: false,
      cookieValue,
      hasExplicitChoice: false,
      allowPersistentCookies: false,
      allowAdDispatch: false,
      metaLdu: true
    };
  }

  return {
    isEu,
    gpc: false,
    cookieValue,
    hasExplicitChoice,
    allowPersistentCookies: true,
    allowAdDispatch: true,
    metaLdu: false
  };
}

/**
 * Privacy-preserving, daily-rotating anonymous visitor hash for EU cookieless
 * or GPC sessions. Never stored in cookies and automatically rotates at UTC midnight.
 */
export async function dailyAnonymousVisitorHash(request: Request, day?: string): Promise<string> {
  const saltDay = day ?? new Date().toISOString().slice(0, 10);
  const ip =
    request.headers.get("cf-connecting-ipv6")?.trim() ||
    request.headers.get("cf-connecting-ip")?.trim() ||
    "noip";
  const ua = request.headers.get("user-agent") ?? "";
  const lang = request.headers.get("accept-language")?.split(",")[0]?.trim() ?? "";
  const material = `anon:${saltDay}:${ip}:${ua}:${lang}`;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(material));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

import type { APIRoute } from "astro";
import { badRequest, json } from "@lib/http";
import { newId } from "@lib/id";
import { getRuntimeEnv, requireAdmin } from "@lib/runtime";

interface StreamReportInput {
  day?: unknown;
  isrc?: unknown;
  upc?: unknown;
  releaseKey?: unknown;
  country?: unknown;
  city?: unknown;
  platform?: unknown;
  streams?: unknown;
  saves?: unknown;
  listeners?: unknown;
  estimatedRevenueUsd?: unknown;
}

interface NormalizedStreamReport {
  day: string;
  isrc: string;
  upc: string;
  releaseKey: string;
  country: string;
  city: string;
  platform: string;
  streams: number;
  saves: number;
  listeners: number;
  estimatedRevenueUsd: number;
}

interface StreamReportDefaults {
  defaultIsrc?: string;
  defaultUpc?: string;
  defaultReleaseKey?: string;
  defaultPlatform?: string;
}

const BATCH_SIZE = 50;

const HEADER_ALIASES: Record<string, keyof StreamReportInput> = {
  day: "day",
  date: "day",
  reportdate: "day",
  reportingdate: "day",
  streamdate: "day",
  activitydate: "day",
  period: "day",
  isrc: "isrc",
  isrccode: "isrc",
  trackisrc: "isrc",
  upc: "upc",
  ean: "upc",
  upcean: "upc",
  releaseupc: "upc",
  releasekey: "releaseKey",
  releaseid: "releaseKey",
  catalognumber: "releaseKey",
  country: "country",
  countrycode: "country",
  territory: "country",
  market: "country",
  region: "country",
  city: "city",
  metro: "city",
  platform: "platform",
  store: "platform",
  dsp: "platform",
  service: "platform",
  channel: "platform",
  partner: "platform",
  streams: "streams",
  plays: "streams",
  streamcount: "streams",
  totalstreams: "streams",
  quantity: "streams",
  units: "streams",
  saves: "saves",
  totalsaves: "saves",
  libraryadds: "saves",
  adds: "saves",
  presaves: "saves",
  listeners: "listeners",
  uniquelisteners: "listeners",
  totallisteners: "listeners",
  revenue: "estimatedRevenueUsd",
  royalties: "estimatedRevenueUsd",
  royalty: "estimatedRevenueUsd",
  royaltyusd: "estimatedRevenueUsd",
  estimatedrevenue: "estimatedRevenueUsd",
  estimatedrevenueusd: "estimatedRevenueUsd",
  netrevenue: "estimatedRevenueUsd",
  netpayable: "estimatedRevenueUsd",
  earnings: "estimatedRevenueUsd",
  amount: "estimatedRevenueUsd",
  usd: "estimatedRevenueUsd"
};

export const POST: APIRoute = async (context) => {
  const env = getRuntimeEnv(context);
  const blocked = await requireAdmin(context.request, env);
  if (blocked) return blocked;

  try {
    const contentType = (context.request.headers.get("content-type") ?? "").toLowerCase();
    let parsed: { rows: NormalizedStreamReport[]; skipped: number };

    if (contentType.includes("text/csv") || contentType.includes("application/csv") || contentType.includes("text/plain")) {
      const csvText = await context.request.text();
      parsed = parseCsvReports(csvText, {
        defaultIsrc: context.url.searchParams.get("defaultIsrc") ?? undefined,
        defaultUpc: context.url.searchParams.get("defaultUpc") ?? undefined,
        defaultReleaseKey: context.url.searchParams.get("defaultReleaseKey") ?? undefined,
        defaultPlatform: context.url.searchParams.get("defaultPlatform") ?? undefined
      });
    } else if (contentType.includes("application/json")) {
      const body = (await context.request.json()) as {
        reports?: unknown;
        csv?: unknown;
        defaultIsrc?: unknown;
        defaultUpc?: unknown;
        defaultReleaseKey?: unknown;
        defaultPlatform?: unknown;
      };

      const defaults: StreamReportDefaults = {
        defaultIsrc: typeof body.defaultIsrc === "string" ? body.defaultIsrc : undefined,
        defaultUpc: typeof body.defaultUpc === "string" ? body.defaultUpc : undefined,
        defaultReleaseKey: typeof body.defaultReleaseKey === "string" ? body.defaultReleaseKey : undefined,
        defaultPlatform: typeof body.defaultPlatform === "string" ? body.defaultPlatform : undefined
      };

      if (typeof body.csv === "string") {
        parsed = parseCsvReports(body.csv, defaults);
      } else if (Array.isArray(body.reports)) {
        parsed = normalizeReportInputs(body.reports as StreamReportInput[], defaults);
      } else {
        return badRequest("Expected JSON body with 'reports' array or 'csv' string.");
      }
    } else {
      return new Response("Expected application/json or text/csv", { status: 415 });
    }

    let imported = 0;
    for (let i = 0; i < parsed.rows.length; i += BATCH_SIZE) {
      const chunk = parsed.rows.slice(i, i + BATCH_SIZE);
      const statements = chunk.map((row) =>
        env.DB.prepare(
          `INSERT INTO dsp_stream_reports (
             id, day, isrc, upc, release_key, country, city, platform,
             streams, saves, listeners, estimated_revenue_usd
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(day, isrc, country, city, platform) DO UPDATE SET
             upc = CASE WHEN excluded.upc != '' THEN excluded.upc ELSE dsp_stream_reports.upc END,
             release_key = CASE WHEN excluded.release_key != '' THEN excluded.release_key ELSE dsp_stream_reports.release_key END,
             streams = excluded.streams,
             saves = excluded.saves,
             listeners = excluded.listeners,
             estimated_revenue_usd = excluded.estimated_revenue_usd`
        ).bind(
          newId("dsr"),
          row.day,
          row.isrc,
          row.upc,
          row.releaseKey,
          row.country,
          row.city,
          row.platform,
          row.streams,
          row.saves,
          row.listeners,
          row.estimatedRevenueUsd
        )
      );
      await env.DB.batch(statements);
      imported += chunk.length;
    }

    return json({ imported, skipped: parsed.skipped });
  } catch (error) {
    if (error instanceof Response) return error;
    return badRequest(error instanceof Error ? error.message : "Failed to ingest stream reports.");
  }
};

export const GET: APIRoute = async (context) => {
  const env = getRuntimeEnv(context);
  const blocked = await requireAdmin(context.request, env);
  if (blocked) return blocked;

  const rawIsrc = context.url.searchParams.get("isrc")?.trim() ?? "";
  const isrc = rawIsrc ? normalizeIsrcValue(rawIsrc) : "";
  const rawDays = Number(context.url.searchParams.get("days") ?? "30");
  const days = Number.isFinite(rawDays) && rawDays >= 1 && rawDays <= 365 ? Math.round(rawDays) : 30;
  const startDay = new Date(Date.now() - (days - 1) * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

  const whereClause = isrc ? "WHERE day >= ? AND isrc = ?" : "WHERE day >= ?";
  const bindings: unknown[] = isrc ? [startDay, isrc] : [startDay];

  const [byDayResult, byCountryResult, rowsResult] = await Promise.all([
    env.DB.prepare(
      `SELECT
         day,
         COALESCE(SUM(streams), 0) AS streams,
         COALESCE(SUM(saves), 0) AS saves,
         COALESCE(SUM(listeners), 0) AS listeners,
         COALESCE(SUM(estimated_revenue_usd), 0) AS estimated_revenue_usd
       FROM dsp_stream_reports
       ${whereClause}
       GROUP BY day
       ORDER BY day ASC`
    )
      .bind(...bindings)
      .all<{ day: string; streams: number; saves: number; listeners: number; estimated_revenue_usd: number }>(),
    env.DB.prepare(
      `SELECT
         country,
         COALESCE(SUM(streams), 0) AS streams,
         COALESCE(SUM(saves), 0) AS saves,
         COALESCE(SUM(listeners), 0) AS listeners,
         COALESCE(SUM(estimated_revenue_usd), 0) AS estimated_revenue_usd
       FROM dsp_stream_reports
       ${whereClause}
       GROUP BY country
       ORDER BY streams DESC, country ASC`
    )
      .bind(...bindings)
      .all<{ country: string; streams: number; saves: number; listeners: number; estimated_revenue_usd: number }>(),
    env.DB.prepare(
      `SELECT
         day, isrc, upc, release_key, country, city, platform,
         streams, saves, listeners, estimated_revenue_usd
       FROM dsp_stream_reports
       ${whereClause}
       ORDER BY day DESC, streams DESC
       LIMIT 500`
    )
      .bind(...bindings)
      .all<{
        day: string;
        isrc: string;
        upc: string;
        release_key: string;
        country: string;
        city: string;
        platform: string;
        streams: number;
        saves: number;
        listeners: number;
        estimated_revenue_usd: number;
      }>()
  ]);

  const byDay = (byDayResult.results ?? []).map((row) => ({
    day: row.day,
    streams: Number(row.streams ?? 0),
    saves: Number(row.saves ?? 0),
    listeners: Number(row.listeners ?? 0),
    estimatedRevenueUsd: roundUsd(Number(row.estimated_revenue_usd ?? 0))
  }));

  const byCountry = (byCountryResult.results ?? []).map((row) => ({
    country: row.country,
    streams: Number(row.streams ?? 0),
    saves: Number(row.saves ?? 0),
    listeners: Number(row.listeners ?? 0),
    estimatedRevenueUsd: roundUsd(Number(row.estimated_revenue_usd ?? 0))
  }));

  const rows = (rowsResult.results ?? []).map((row) => ({
    day: row.day,
    isrc: row.isrc,
    upc: row.upc,
    releaseKey: row.release_key,
    country: row.country,
    city: row.city,
    platform: row.platform,
    streams: Number(row.streams ?? 0),
    saves: Number(row.saves ?? 0),
    listeners: Number(row.listeners ?? 0),
    estimatedRevenueUsd: roundUsd(Number(row.estimated_revenue_usd ?? 0))
  }));

  const totals = byDay.reduce(
    (acc, item) => ({
      streams: acc.streams + item.streams,
      saves: acc.saves + item.saves,
      listeners: acc.listeners + item.listeners,
      estimatedRevenueUsd: roundUsd(acc.estimatedRevenueUsd + item.estimatedRevenueUsd)
    }),
    { streams: 0, saves: 0, listeners: 0, estimatedRevenueUsd: 0 }
  );

  return json({
    days,
    isrc: isrc || null,
    totals,
    byDay,
    byCountry,
    rows
  });
};

function parseCsvReports(
  csvText: string,
  defaults: StreamReportDefaults
): { rows: NormalizedStreamReport[]; skipped: number } {
  const cleaned = csvText.replace(/^\uFEFF/, "");
  const matrix = parseCsvMatrix(cleaned);
  if (matrix.length < 2) {
    return { rows: [], skipped: 0 };
  }

  const headerRow = matrix[0];
  const mappedFields = new Set<keyof StreamReportInput>();
  const columnMap: Array<keyof StreamReportInput | null> = headerRow.map((rawHeader) => {
    const key = rawHeader.toLowerCase().replace(/[^a-z0-9]/g, "");
    const field = HEADER_ALIASES[key] ?? null;
    if (!field) return null;
    // Avoid letting a secondary alias (e.g. "region") overwrite an explicit primary column (e.g. "country").
    if (key === "region" && headerRow.some((h) => ["country", "countrycode", "territory", "market"].includes(h.toLowerCase().replace(/[^a-z0-9]/g, "")))) {
      return null;
    }
    if (mappedFields.has(field)) return null;
    mappedFields.add(field);
    return field;
  });

  const inputs: StreamReportInput[] = [];
  for (let r = 1; r < matrix.length; r += 1) {
    const cells = matrix[r];
    if (cells.every((cell) => cell.trim() === "")) continue;
    const item: StreamReportInput = {};
    for (let c = 0; c < columnMap.length; c += 1) {
      const field = columnMap[c];
      if (!field) continue;
      item[field] = cells[c] ?? "";
    }
    inputs.push(item);
  }

  return normalizeReportInputs(inputs, defaults);
}

function normalizeReportInputs(
  inputs: StreamReportInput[],
  defaults: StreamReportDefaults
): { rows: NormalizedStreamReport[]; skipped: number } {
  const rows: NormalizedStreamReport[] = [];
  let skipped = 0;

  for (const input of inputs) {
    if (!input || typeof input !== "object") {
      skipped += 1;
      continue;
    }

    const day = normalizeDay(input.day);
    const streams = parseNonNegativeInt(input.streams);
    if (!day || streams === null) {
      skipped += 1;
      continue;
    }

    const saves = parseNonNegativeInt(input.saves) ?? 0;
    const listeners = parseNonNegativeInt(input.listeners) ?? 0;
    const estimatedRevenueUsd = parseNonNegativeFloat(input.estimatedRevenueUsd) ?? 0;

    const rawIsrc = firstNonEmpty(input.isrc, defaults.defaultIsrc);
    const rawUpc = firstNonEmpty(input.upc, defaults.defaultUpc);
    const rawReleaseKey = firstNonEmpty(input.releaseKey, defaults.defaultReleaseKey);
    const rawCountry = firstNonEmpty(input.country);
    const rawCity = firstNonEmpty(input.city);
    const rawPlatform = firstNonEmpty(input.platform, defaults.defaultPlatform) || "spotify";

    rows.push({
      day,
      isrc: rawIsrc ? normalizeIsrcValue(rawIsrc) : "",
      upc: rawUpc.replace(/[^A-Za-z0-9]/g, "").slice(0, 32),
      releaseKey: rawReleaseKey.slice(0, 128),
      country: rawCountry.toUpperCase().slice(0, 64),
      city: rawCity.slice(0, 120),
      platform: normalizePlatform(rawPlatform),
      streams,
      saves,
      listeners,
      estimatedRevenueUsd: roundUsd(estimatedRevenueUsd)
    });
  }

  return { rows, skipped };
}

function parseCsvMatrix(text: string): string[][] {
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          currentField += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      currentRow.push(currentField);
      currentField = "";
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i += 1;
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = "";
    } else if (ch === "\n") {
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = "";
    } else {
      currentField += ch;
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }

  return rows;
}

function normalizeDay(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  const isoMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/);
  if (isoMatch) {
    return validateYmd(isoMatch[1], isoMatch[2], isoMatch[3]);
  }

  const slashYmd = trimmed.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
  if (slashYmd) {
    return validateYmd(slashYmd[1], slashYmd[2].padStart(2, "0"), slashYmd[3].padStart(2, "0"));
  }

  const usMatch = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (usMatch) {
    return validateYmd(usMatch[3], usMatch[1].padStart(2, "0"), usMatch[2].padStart(2, "0"));
  }

  return null;
}

function validateYmd(yearStr: string, monthStr: string, dayStr: string): string | null {
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  return `${yearStr}-${monthStr}-${dayStr}`;
}

function parseNonNegativeInt(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
  }
  if (typeof value !== "string") return null;
  const cleaned = value.trim().replace(/,/g, "");
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) && num >= 0 ? Math.round(num) : null;
}

function parseNonNegativeFloat(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 ? value : null;
  }
  if (typeof value !== "string") return null;
  const cleaned = value.trim().replace(/[$,\s]/g, "");
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) && num >= 0 ? num : null;
}

function firstNonEmpty(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function normalizeIsrcValue(value: string): string {
  return value.trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 24);
}

function normalizePlatform(raw: string): string {
  const lower = raw.trim().toLowerCase();
  if (!lower) return "spotify";
  if (lower.includes("spotify")) return "spotify";
  if (lower.includes("apple") || lower.includes("itunes")) return "apple";
  if (lower.includes("youtube")) return "youtube";
  if (lower.includes("amazon")) return "amazon";
  if (lower.includes("tidal")) return "tidal";
  if (lower.includes("deezer")) return "deezer";
  if (lower.includes("soundcloud")) return "soundcloud";
  if (lower.includes("bandcamp")) return "bandcamp";
  return lower.slice(0, 40);
}

function roundUsd(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

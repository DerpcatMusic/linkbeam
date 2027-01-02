import type { RuntimeEnv } from "@lib/runtime";
import type { Platform, SmartLink } from "@lib/types";

export interface LinkStats {
  views: number;
  clicks: number;
  presaves: number;
  ctr: number;
  subscriberCount: number;
}

export interface AnalyticsFilters {
  country?: string;
  city?: string;
  platform?: string;
  campaign?: string;
  quality?: string;
}

export interface TimeseriesPoint {
  day: string;
  views: number;
  clicks: number;
  presaves: number;
}

export type Granularity = "daily" | "hourly";
export type HourRange = 24 | 48 | 168;

export interface AnalyticsOptions {
  days: 7 | 30 | 90;
  view: "chart" | "table";
  unique: boolean;
  granularity: Granularity;
  hours: HourRange;
}

export interface FunnelStats {
  pageViews: number;
  viewContents: number;
  tapRate: number;
}

export interface ConversionFunnel {
  landingHits: number;
  verifiedViews: number;
  audioPlays: number;
  qualifiedTaps: number;
  appHandoffs: number;
  presaves: number;
  avgDwellMs: number;
  avgIntentScore: number;
  repeatFanRate: number;
}

export interface GeoConversionRow {
  country: string;
  region: string;
  city: string;
  metroCode: string;
  latitude: number | null;
  longitude: number | null;
  views: number;
  uniqueVisitors: number;
  clicks: number;
  presaves: number;
  ctr: number;
  audioPlays: number;
  audioPlayRate: number;
  appHandoffs: number;
  handoffRate: number;
  topPlatform: string;
  avgIntentScore: number;
  repeatFans: number;
}

export interface TrafficQualityBreakdown {
  clean: number;
  datacenter: number;
  tzMismatch: number;
  gpcLimited: number;
  euAnon: number;
  total: number;
  inAppBrowserCount: number;
  inAppBrowserShare: number;
}

export interface SuperfanStats {
  totalVisitors: number;
  repeatVisitors: number;
  repeatRate: number;
  avgReleasesTouched: number;
}

export interface StreamAttributionCountryRow {
  country: string;
  clicks: number;
  streams: number;
  saves: number;
  revenueUsd: number;
  rpc: number;
}

export interface StreamAttributionSummary {
  totalStreams: number;
  totalSaves: number;
  totalListeners: number;
  totalRevenueUsd: number;
  streamThroughRate: number;
  revenuePerClick: number;
  byCountry: StreamAttributionCountryRow[];
}

export interface CatalogOverview {
  totalViews: number;
  totalClicks: number;
  totalPresaves: number;
  totalAudioPlays: number;
  totalAppHandoffs: number;
  globalCtr: number;
  topCountries: GeoConversionRow[];
  topCities: GeoConversionRow[];
  topPlatforms: PlatformClicks[];
}

export interface HeatmapCell {
  weekday: number;
  hour: number;
  count: number;
}

export interface HourHeatmap {
  cells: HeatmapCell[];
  max: number;
  total: number;
}

export interface AnalyticsTableRow extends TimeseriesPoint {
  ctrLabel: string;
}

export interface PlatformClicks {
  platform: Platform;
  clicks: number;
}

export interface GeoBreakdownRow {
  country: string;
  count: number;
  share: number;
}

export interface UtmBreakdownRow {
  utm_source: string;
  utm_campaign: string;
  count: number;
  share: number;
}

export interface AnalyticsBreakdownRow {
  label: string;
  count: number;
  share: number;
}

export interface ChartMarker {
  x: number;
  viewsY: number;
  clicksY: number;
  day: string;
  label: string;
  views: number;
  clicks: number;
  presaves: number;
  tapRate: number;
  priorViews: number | null;
  priorClicks: number | null;
  deltaViews: number | null;
  deltaClicks: number | null;
}

export function formatChartDelta(delta: number | null, prior: number | null): string | null {
  if (delta === null || prior === null) return null;
  if (delta === 0) return "±0";
  const sign = delta > 0 ? "+" : "";
  const pct = prior > 0 ? (delta / prior) * 100 : null;
  const pctPart = pct !== null ? ` / ${sign}${pct.toFixed(1)}%` : "";
  return `${sign}${delta}${pctPart}`;
}

export interface DualSeriesChart {
  width: number;
  height: number;
  plotWidth: number;
  plotHeight: number;
  padding: { top: number; right: number; bottom: number; left: number };
  viewsArea: string;
  clicksArea: string;
  viewsLine: string;
  clicksLine: string;
  yTicks: Array<{ y: number; value: number; label: string }>;
  xTicks: Array<{ x: number; label: string; anchor?: "start" | "middle" | "end" }>;
  markers: ChartMarker[];
}

export function normalizeAnalyticsOptions(params: URLSearchParams): AnalyticsOptions {
  const range = Number(params.get("range"));
  // Default to a week of daily points — operators check this often; 30/90 stay one click away.
  const days = range === 30 || range === 90 ? range : 7;
  const view = params.get("view") === "table" ? "table" : "chart";
  const unique = params.get("unique") === "1";
  const granularity: Granularity = params.get("granularity") === "hourly" ? "hourly" : "daily";
  const hourRange = Number(params.get("hours"));
  const hours: HourRange = hourRange === 48 || hourRange === 168 ? hourRange : 24;
  return { days, view, unique, granularity, hours };
}

export function analyticsTableRows(points: TimeseriesPoint[]): AnalyticsTableRow[] {
  return [...points]
    .reverse()
    .map((point) => ({
      ...point,
      ctrLabel: point.views > 0 ? `${((point.clicks / point.views) * 100).toFixed(1)}%` : "—"
    }));
}

function buildFilterClauses(
  filters?: AnalyticsFilters,
  alias = ""
): { sql: string; bindings: unknown[]; active: boolean } {
  if (!filters) return { sql: "", bindings: [], active: false };
  const prefix = alias ? `${alias}.` : "";
  const clauses: string[] = [];
  const bindings: unknown[] = [];

  const country = filters.country?.trim().toUpperCase();
  if (country) {
    clauses.push(`${prefix}country = ?`);
    bindings.push(country);
  }
  const city = filters.city?.trim();
  if (city) {
    clauses.push(`${prefix}city = ?`);
    bindings.push(city);
  }
  const platform = filters.platform?.trim().toLowerCase();
  if (platform) {
    clauses.push(`${prefix}platform = ?`);
    bindings.push(platform);
  }
  const campaign = filters.campaign?.trim();
  if (campaign) {
    clauses.push(`(${prefix}utm_campaign = ? OR ${prefix}campaign_id = ?)`);
    bindings.push(campaign, campaign);
  }
  const quality = filters.quality?.trim().toLowerCase();
  if (quality) {
    clauses.push(`${prefix}traffic_quality = ?`);
    bindings.push(quality);
  }

  return {
    sql: clauses.length > 0 ? ` AND ${clauses.join(" AND ")}` : "",
    bindings,
    active: clauses.length > 0
  };
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

export async function getLinkStats(env: RuntimeEnv, linkId: string): Promise<LinkStats> {
  const metrics = await env.DB.prepare(
    `SELECT COALESCE(SUM(views), 0) AS views, COALESCE(SUM(clicks), 0) AS clicks, COALESCE(SUM(presaves), 0) AS presaves
     FROM daily_metrics WHERE link_id = ?`
  )
    .bind(linkId)
    .first<{ views: number; clicks: number; presaves: number }>();

  const subscribers = await env.DB.prepare("SELECT COUNT(*) AS count FROM subscribers WHERE link_id = ?")
    .bind(linkId)
    .first<{ count: number }>();

  const views = metrics?.views ?? 0;
  const clicks = metrics?.clicks ?? 0;
  const presaves = metrics?.presaves ?? 0;
  const ctr = views > 0 ? clicks / views : 0;

  return {
    views,
    clicks,
    presaves,
    ctr,
    subscriberCount: subscribers?.count ?? 0
  };
}

/**
 * Single batched GROUP BY link_id query across daily_metrics + subscribers
 * replacing the sequential N-query getLinkStats loop on /admin.
 */
export async function getLinksStatsMap(env: RuntimeEnv, linkIds: string[]): Promise<Map<string, LinkStats>> {
  const map = new Map<string, LinkStats>();
  const uniqueIds = [...new Set(linkIds.filter(Boolean))];
  for (const id of uniqueIds) {
    map.set(id, { views: 0, clicks: 0, presaves: 0, ctr: 0, subscriberCount: 0 });
  }
  if (uniqueIds.length === 0) return map;

  // Chunk at 45 IDs (90 bound params per statement) to stay safely under D1's 100-parameter limit.
  const chunks = chunkArray(uniqueIds, 45);
  const results = await Promise.all(
    chunks.map(async (chunk) => {
      const ph = placeholders(chunk.length);
      const res = await env.DB.prepare(
        `SELECT link_id,
                COALESCE(SUM(views), 0) AS views,
                COALESCE(SUM(clicks), 0) AS clicks,
                COALESCE(SUM(presaves), 0) AS presaves,
                COALESCE(SUM(subscriber_count), 0) AS subscriberCount
         FROM (
           SELECT link_id, views, clicks, presaves, 0 AS subscriber_count
           FROM daily_metrics
           WHERE link_id IN (${ph})
           UNION ALL
           SELECT link_id, 0 AS views, 0 AS clicks, 0 AS presaves, 1 AS subscriber_count
           FROM subscribers
           WHERE link_id IN (${ph})
         )
         GROUP BY link_id`
      )
        .bind(...chunk, ...chunk)
        .all<{ link_id: string; views: number; clicks: number; presaves: number; subscriberCount: number }>();
      return res.results ?? [];
    })
  );

  for (const rows of results) {
    for (const row of rows) {
      const views = Number(row.views ?? 0);
      const clicks = Number(row.clicks ?? 0);
      const presaves = Number(row.presaves ?? 0);
      const subscriberCount = Number(row.subscriberCount ?? 0);
      map.set(row.link_id, {
        views,
        clicks,
        presaves,
        ctr: views > 0 ? clicks / views : 0,
        subscriberCount
      });
    }
  }

  return map;
}

export async function getLinkTimeseries(
  env: RuntimeEnv,
  linkId: string,
  days: number,
  filters?: AnalyticsFilters
): Promise<TimeseriesPoint[]> {
  const startDay = startDayForRange(days);
  const filter = buildFilterClauses(filters);

  let rows: TimeseriesPoint[];
  if (!filter.active) {
    const result = await env.DB.prepare(
      `SELECT day,
              COALESCE(SUM(views), 0) AS views,
              COALESCE(SUM(clicks), 0) AS clicks,
              COALESCE(SUM(presaves), 0) AS presaves
       FROM daily_metrics
       WHERE link_id = ? AND day >= ?
       GROUP BY day
       ORDER BY day ASC`
    )
      .bind(linkId, startDay)
      .all<TimeseriesPoint>();
    rows = result.results ?? [];
  } else {
    const result = await env.DB.prepare(
      `SELECT day,
              COALESCE(SUM(CASE WHEN kind = 'view' AND qualified = 1 THEN 1 ELSE 0 END), 0) AS views,
              COALESCE(SUM(CASE WHEN kind IN ('click', 'presave') AND qualified = 1 THEN 1 ELSE 0 END), 0) AS clicks,
              COALESCE(SUM(CASE WHEN (kind = 'presave' AND qualified = 1) OR kind = 'subscribe' THEN 1 ELSE 0 END), 0) AS presaves
       FROM metric_events
       WHERE link_id = ? AND day >= ?${filter.sql}
       GROUP BY day
       ORDER BY day ASC`
    )
      .bind(linkId, startDay, ...filter.bindings)
      .all<TimeseriesPoint>();
    rows = result.results ?? [];
  }

  const byDay = new Map(rows.map((row) => [row.day, row]));
  const points: TimeseriesPoint[] = [];
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const day = new Date(Date.now() - offset * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    points.push(byDay.get(day) ?? { day, views: 0, clicks: 0, presaves: 0 });
  }
  return points;
}

export async function getUniqueTimeseries(
  env: RuntimeEnv,
  linkId: string,
  days: number,
  filters?: AnalyticsFilters
): Promise<TimeseriesPoint[]> {
  const startDay = startDayForRange(days);
  const filter = buildFilterClauses(filters);
  const result = await env.DB.prepare(
    `SELECT day,
            COUNT(DISTINCT CASE WHEN kind = 'view' AND qualified = 1 AND visitor_hash != '' THEN visitor_hash END) AS views,
            COUNT(DISTINCT CASE WHEN kind IN ('click', 'presave') AND qualified = 1 AND visitor_hash != '' THEN visitor_hash END) AS clicks,
            COUNT(DISTINCT CASE WHEN ((kind = 'presave' AND qualified = 1) OR kind = 'subscribe') AND visitor_hash != '' THEN visitor_hash END) AS presaves
     FROM metric_events
     WHERE link_id = ? AND day >= ?${filter.sql}
     GROUP BY day
     ORDER BY day ASC`
  )
    .bind(linkId, startDay, ...filter.bindings)
    .all<TimeseriesPoint>();

  const byDay = new Map((result.results ?? []).map((row) => [row.day, row]));
  const points: TimeseriesPoint[] = [];
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const day = new Date(Date.now() - offset * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    points.push(byDay.get(day) ?? { day, views: 0, clicks: 0, presaves: 0 });
  }
  return points;
}

export async function getPlatformClicks(
  env: RuntimeEnv,
  linkId: string,
  filters?: AnalyticsFilters,
  days?: number
): Promise<PlatformClicks[]> {
  const filter = buildFilterClauses(filters);
  if (!filter.active && days === undefined) {
    const result = await env.DB.prepare(
      `SELECT platform, COALESCE(SUM(clicks), 0) + COALESCE(SUM(presaves), 0) AS clicks
       FROM daily_metrics
       WHERE link_id = ? AND platform != ''
       GROUP BY platform
       ORDER BY clicks DESC`
    )
      .bind(linkId)
      .all<PlatformClicks>();
    return result.results ?? [];
  }

  const dayClause = days !== undefined ? " AND day >= ?" : "";
  const bindings: unknown[] = [linkId];
  if (days !== undefined) bindings.push(startDayForRange(days));
  bindings.push(...filter.bindings);

  const result = await env.DB.prepare(
    `SELECT platform, COUNT(*) AS clicks
     FROM metric_events
     WHERE link_id = ?${dayClause} AND kind IN ('click', 'presave') AND qualified = 1 AND platform != ''${filter.sql}
     GROUP BY platform
     ORDER BY clicks DESC`
  )
    .bind(...bindings)
    .all<PlatformClicks>();
  return result.results ?? [];
}

export async function getLinksTimeseries(env: RuntimeEnv, linkIds: string[], days: number): Promise<Map<string, TimeseriesPoint[]>> {
  const map = new Map<string, TimeseriesPoint[]>();
  const uniqueIds = [...new Set(linkIds.filter(Boolean))];
  const dayBuckets: string[] = [];
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    dayBuckets.push(new Date(Date.now() - offset * 24 * 60 * 60 * 1000).toISOString().slice(0, 10));
  }
  if (uniqueIds.length === 0) return map;

  const startDay = dayBuckets[0];
  const chunks = chunkArray(uniqueIds, 90);
  const byLinkAndDay = new Map<string, Map<string, TimeseriesPoint>>();

  await Promise.all(
    chunks.map(async (chunk) => {
      const ph = placeholders(chunk.length);
      const result = await env.DB.prepare(
        `SELECT link_id,
                day,
                COALESCE(SUM(views), 0) AS views,
                COALESCE(SUM(clicks), 0) AS clicks,
                COALESCE(SUM(presaves), 0) AS presaves
         FROM daily_metrics
         WHERE link_id IN (${ph}) AND day >= ?
         GROUP BY link_id, day
         ORDER BY day ASC`
      )
        .bind(...chunk, startDay)
        .all<TimeseriesPoint & { link_id: string }>();

      for (const row of result.results ?? []) {
        let dayMap = byLinkAndDay.get(row.link_id);
        if (!dayMap) {
          dayMap = new Map();
          byLinkAndDay.set(row.link_id, dayMap);
        }
        dayMap.set(row.day, {
          day: row.day,
          views: Number(row.views ?? 0),
          clicks: Number(row.clicks ?? 0),
          presaves: Number(row.presaves ?? 0)
        });
      }
    })
  );

  for (const linkId of uniqueIds) {
    const dayMap = byLinkAndDay.get(linkId);
    map.set(
      linkId,
      dayBuckets.map((day) => dayMap?.get(day) ?? { day, views: 0, clicks: 0, presaves: 0 })
    );
  }
  return map;
}

function startDayForRange(days: number): string {
  return new Date(Date.now() - (days - 1) * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export async function getGeoBreakdown(
  env: RuntimeEnv,
  linkId: string,
  days: number,
  filters?: AnalyticsFilters
): Promise<GeoBreakdownRow[]> {
  const startDay = startDayForRange(days);
  const filter = buildFilterClauses(filters);
  const result = await env.DB.prepare(
    `SELECT country, COUNT(*) AS count
     FROM metric_events
     WHERE link_id = ? AND day >= ? AND country != '' AND (kind NOT IN ('view', 'click', 'presave') OR qualified = 1)${filter.sql}
     GROUP BY country
     ORDER BY count DESC`
  )
    .bind(linkId, startDay, ...filter.bindings)
    .all<{ country: string; count: number }>();

  const rows = result.results ?? [];
  const total = rows.reduce((sum, row) => sum + row.count, 0);
  return rows.map((row) => ({
    country: row.country,
    count: row.count,
    share: total > 0 ? row.count / total : 0
  }));
}

interface RawGeoAggRow {
  country: string;
  region?: string;
  city?: string;
  metroCode?: string;
  latitude: number | null;
  longitude: number | null;
  views: number;
  uniqueVisitors: number;
  clicks: number;
  presaves: number;
  audioPlays: number;
  appHandoffs: number;
  avgIntentScore: number;
  repeatFans: number;
}

function mapRawGeoRow(row: RawGeoAggRow, topPlatform: string): GeoConversionRow {
  const views = Number(row.views ?? 0);
  const clicks = Number(row.clicks ?? 0);
  const presaves = Number(row.presaves ?? 0);
  const audioPlays = Number(row.audioPlays ?? 0);
  const appHandoffs = Number(row.appHandoffs ?? 0);
  return {
    country: row.country || "",
    region: row.region || "",
    city: row.city || "",
    metroCode: row.metroCode || "",
    latitude: row.latitude !== null && row.latitude !== undefined ? Number(row.latitude) : null,
    longitude: row.longitude !== null && row.longitude !== undefined ? Number(row.longitude) : null,
    views,
    uniqueVisitors: Number(row.uniqueVisitors ?? 0),
    clicks,
    presaves,
    ctr: views > 0 ? clicks / views : 0,
    audioPlays,
    audioPlayRate: views > 0 ? audioPlays / views : 0,
    appHandoffs,
    handoffRate: clicks > 0 ? appHandoffs / clicks : 0,
    topPlatform,
    avgIntentScore: Number(row.avgIntentScore ?? 0),
    repeatFans: Number(row.repeatFans ?? 0)
  };
}

export async function getGeoConversionBreakdown(
  env: RuntimeEnv,
  linkId: string,
  days: number,
  filters?: AnalyticsFilters
): Promise<GeoConversionRow[]> {
  const startDay = startDayForRange(days);
  const filter = buildFilterClauses(filters, "m");
  const plainFilter = buildFilterClauses(filters);

  const [geoResult, topPlatformResult] = await Promise.all([
    env.DB.prepare(
      `SELECT
         m.country AS country,
         AVG(m.latitude) AS latitude,
         AVG(m.longitude) AS longitude,
         COALESCE(SUM(CASE WHEN m.kind = 'view' AND m.qualified = 1 THEN 1 ELSE 0 END), 0) AS views,
         COUNT(DISTINCT CASE WHEN m.visitor_hash != '' AND (m.kind NOT IN ('view', 'click', 'presave') OR m.qualified = 1) THEN m.visitor_hash END) AS uniqueVisitors,
         COALESCE(SUM(CASE WHEN m.kind IN ('click', 'presave') AND m.qualified = 1 THEN 1 ELSE 0 END), 0) AS clicks,
         COALESCE(SUM(CASE WHEN (m.kind = 'presave' AND m.qualified = 1) OR m.kind = 'subscribe' THEN 1 ELSE 0 END), 0) AS presaves,
         COALESCE(SUM(CASE WHEN (m.kind = 'audio_play' OR m.audio_played = 1) AND (m.kind NOT IN ('view', 'click', 'presave') OR m.qualified = 1) THEN 1 ELSE 0 END), 0) AS audioPlays,
         COALESCE(SUM(CASE WHEN m.handoff_status = 'app_opened' AND (m.kind NOT IN ('view', 'click', 'presave') OR m.qualified = 1) THEN 1 ELSE 0 END), 0) AS appHandoffs,
         COALESCE(AVG(CASE WHEN m.intent_score > 0 AND (m.kind NOT IN ('view', 'click', 'presave') OR m.qualified = 1) THEN m.intent_score END), 0) AS avgIntentScore,
         COUNT(DISTINCT CASE WHEN m.visitor_hash != '' AND COALESCE(v.releases_count, 1) > 1 AND (m.kind NOT IN ('view', 'click', 'presave') OR m.qualified = 1) THEN m.visitor_hash END) AS repeatFans
       FROM metric_events m
       LEFT JOIN visitors v ON v.visitor_hash = m.visitor_hash
       WHERE m.link_id = ? AND m.day >= ? AND m.country != ''${filter.sql}
       GROUP BY m.country
       ORDER BY clicks DESC, views DESC`
    )
      .bind(linkId, startDay, ...filter.bindings)
      .all<RawGeoAggRow>(),
    env.DB.prepare(
      `SELECT country, platform, COUNT(*) AS cnt
       FROM metric_events
       WHERE link_id = ? AND day >= ? AND country != '' AND platform != '' AND kind IN ('click', 'presave') AND qualified = 1${plainFilter.sql}
       GROUP BY country, platform
       ORDER BY cnt DESC`
    )
      .bind(linkId, startDay, ...plainFilter.bindings)
      .all<{ country: string; platform: string; cnt: number }>()
  ]);

  const topPlatformByCountry = new Map<string, string>();
  for (const row of topPlatformResult.results ?? []) {
    if (!topPlatformByCountry.has(row.country)) {
      topPlatformByCountry.set(row.country, row.platform);
    }
  }

  return (geoResult.results ?? []).map((row) => mapRawGeoRow(row, topPlatformByCountry.get(row.country) ?? ""));
}

export async function getRegionConversionBreakdown(
  env: RuntimeEnv,
  linkId: string,
  days: number,
  country?: string,
  filters?: AnalyticsFilters
): Promise<GeoConversionRow[]> {
  const mergedFilters: AnalyticsFilters = {
    ...filters,
    country: country?.trim() || filters?.country
  };
  const startDay = startDayForRange(days);
  const filter = buildFilterClauses(mergedFilters, "m");
  const plainFilter = buildFilterClauses(mergedFilters);

  const [geoResult, topPlatformResult] = await Promise.all([
    env.DB.prepare(
      `SELECT
         m.country AS country,
         m.region AS region,
         AVG(m.latitude) AS latitude,
         AVG(m.longitude) AS longitude,
         COALESCE(SUM(CASE WHEN m.kind = 'view' AND m.qualified = 1 THEN 1 ELSE 0 END), 0) AS views,
         COUNT(DISTINCT CASE WHEN m.visitor_hash != '' AND (m.kind NOT IN ('view', 'click', 'presave') OR m.qualified = 1) THEN m.visitor_hash END) AS uniqueVisitors,
         COALESCE(SUM(CASE WHEN m.kind IN ('click', 'presave') AND m.qualified = 1 THEN 1 ELSE 0 END), 0) AS clicks,
         COALESCE(SUM(CASE WHEN (m.kind = 'presave' AND m.qualified = 1) OR m.kind = 'subscribe' THEN 1 ELSE 0 END), 0) AS presaves,
         COALESCE(SUM(CASE WHEN (m.kind = 'audio_play' OR m.audio_played = 1) AND (m.kind NOT IN ('view', 'click', 'presave') OR m.qualified = 1) THEN 1 ELSE 0 END), 0) AS audioPlays,
         COALESCE(SUM(CASE WHEN m.handoff_status = 'app_opened' AND (m.kind NOT IN ('view', 'click', 'presave') OR m.qualified = 1) THEN 1 ELSE 0 END), 0) AS appHandoffs,
         COALESCE(AVG(CASE WHEN m.intent_score > 0 AND (m.kind NOT IN ('view', 'click', 'presave') OR m.qualified = 1) THEN m.intent_score END), 0) AS avgIntentScore,
         COUNT(DISTINCT CASE WHEN m.visitor_hash != '' AND COALESCE(v.releases_count, 1) > 1 AND (m.kind NOT IN ('view', 'click', 'presave') OR m.qualified = 1) THEN m.visitor_hash END) AS repeatFans
       FROM metric_events m
       LEFT JOIN visitors v ON v.visitor_hash = m.visitor_hash
       WHERE m.link_id = ? AND m.day >= ? AND m.region != ''${filter.sql}
       GROUP BY m.country, m.region
       ORDER BY clicks DESC, views DESC
       LIMIT 100`
    )
      .bind(linkId, startDay, ...filter.bindings)
      .all<RawGeoAggRow>(),
    env.DB.prepare(
      `SELECT country, region, platform, COUNT(*) AS cnt
       FROM metric_events
       WHERE link_id = ? AND day >= ? AND region != '' AND platform != '' AND kind IN ('click', 'presave') AND qualified = 1${plainFilter.sql}
       GROUP BY country, region, platform
       ORDER BY cnt DESC`
    )
      .bind(linkId, startDay, ...plainFilter.bindings)
      .all<{ country: string; region: string; platform: string; cnt: number }>()
  ]);

  const topPlatformByKey = new Map<string, string>();
  for (const row of topPlatformResult.results ?? []) {
    const key = `${row.country}|${row.region}`;
    if (!topPlatformByKey.has(key)) topPlatformByKey.set(key, row.platform);
  }

  return (geoResult.results ?? []).map((row) =>
    mapRawGeoRow(row, topPlatformByKey.get(`${row.country}|${row.region ?? ""}`) ?? "")
  );
}

export async function getCityConversionBreakdown(
  env: RuntimeEnv,
  linkId: string,
  days: number,
  country?: string,
  filters?: AnalyticsFilters
): Promise<GeoConversionRow[]> {
  const mergedFilters: AnalyticsFilters = {
    ...filters,
    country: country?.trim() || filters?.country
  };
  const startDay = startDayForRange(days);
  const filter = buildFilterClauses(mergedFilters, "m");
  const plainFilter = buildFilterClauses(mergedFilters);

  const [geoResult, topPlatformResult] = await Promise.all([
    env.DB.prepare(
      `SELECT
         m.country AS country,
         m.region AS region,
         m.city AS city,
         MAX(m.metro_code) AS metroCode,
         AVG(m.latitude) AS latitude,
         AVG(m.longitude) AS longitude,
         COALESCE(SUM(CASE WHEN m.kind = 'view' AND m.qualified = 1 THEN 1 ELSE 0 END), 0) AS views,
         COUNT(DISTINCT CASE WHEN m.visitor_hash != '' AND (m.kind NOT IN ('view', 'click', 'presave') OR m.qualified = 1) THEN m.visitor_hash END) AS uniqueVisitors,
         COALESCE(SUM(CASE WHEN m.kind IN ('click', 'presave') AND m.qualified = 1 THEN 1 ELSE 0 END), 0) AS clicks,
         COALESCE(SUM(CASE WHEN (m.kind = 'presave' AND m.qualified = 1) OR m.kind = 'subscribe' THEN 1 ELSE 0 END), 0) AS presaves,
         COALESCE(SUM(CASE WHEN (m.kind = 'audio_play' OR m.audio_played = 1) AND (m.kind NOT IN ('view', 'click', 'presave') OR m.qualified = 1) THEN 1 ELSE 0 END), 0) AS audioPlays,
         COALESCE(SUM(CASE WHEN m.handoff_status = 'app_opened' AND (m.kind NOT IN ('view', 'click', 'presave') OR m.qualified = 1) THEN 1 ELSE 0 END), 0) AS appHandoffs,
         COALESCE(AVG(CASE WHEN m.intent_score > 0 AND (m.kind NOT IN ('view', 'click', 'presave') OR m.qualified = 1) THEN m.intent_score END), 0) AS avgIntentScore,
         COUNT(DISTINCT CASE WHEN m.visitor_hash != '' AND COALESCE(v.releases_count, 1) > 1 AND (m.kind NOT IN ('view', 'click', 'presave') OR m.qualified = 1) THEN m.visitor_hash END) AS repeatFans
       FROM metric_events m
       LEFT JOIN visitors v ON v.visitor_hash = m.visitor_hash
       WHERE m.link_id = ? AND m.day >= ? AND m.city != ''${filter.sql}
       GROUP BY m.country, m.region, m.city
       ORDER BY clicks DESC, views DESC
       LIMIT 100`
    )
      .bind(linkId, startDay, ...filter.bindings)
      .all<RawGeoAggRow>(),
    env.DB.prepare(
      `SELECT country, region, city, platform, COUNT(*) AS cnt
       FROM metric_events
       WHERE link_id = ? AND day >= ? AND city != '' AND platform != '' AND kind IN ('click', 'presave') AND qualified = 1${plainFilter.sql}
       GROUP BY country, region, city, platform
       ORDER BY cnt DESC`
    )
      .bind(linkId, startDay, ...plainFilter.bindings)
      .all<{ country: string; region: string; city: string; platform: string; cnt: number }>()
  ]);

  const topPlatformByKey = new Map<string, string>();
  for (const row of topPlatformResult.results ?? []) {
    const key = `${row.country}|${row.region}|${row.city}`;
    if (!topPlatformByKey.has(key)) topPlatformByKey.set(key, row.platform);
  }

  return (geoResult.results ?? []).map((row) =>
    mapRawGeoRow(row, topPlatformByKey.get(`${row.country}|${row.region ?? ""}|${row.city ?? ""}`) ?? "")
  );
}

export async function getConversionFunnel(
  env: RuntimeEnv,
  linkId: string,
  days: number,
  filters?: AnalyticsFilters
): Promise<ConversionFunnel> {
  const startDay = startDayForRange(days);
  const filter = buildFilterClauses(filters, "m");
  const row = await env.DB.prepare(
    `SELECT
       COALESCE(SUM(CASE WHEN m.kind = 'view' THEN 1 ELSE 0 END), 0) AS landingHits,
       COALESCE(SUM(CASE WHEN m.kind = 'view' AND m.qualified = 1 THEN 1 ELSE 0 END), 0) AS verifiedViews,
       COALESCE(SUM(CASE WHEN (m.kind = 'audio_play' OR m.audio_played = 1) AND (m.kind NOT IN ('view', 'click', 'presave') OR m.qualified = 1) THEN 1 ELSE 0 END), 0) AS audioPlays,
       COALESCE(SUM(CASE WHEN m.kind IN ('click', 'presave') AND m.qualified = 1 THEN 1 ELSE 0 END), 0) AS qualifiedTaps,
       COALESCE(SUM(CASE WHEN m.handoff_status = 'app_opened' AND (m.kind NOT IN ('view', 'click', 'presave') OR m.qualified = 1) THEN 1 ELSE 0 END), 0) AS appHandoffs,
       COALESCE(SUM(CASE WHEN (m.kind = 'presave' AND m.qualified = 1) OR m.kind = 'subscribe' THEN 1 ELSE 0 END), 0) AS presaves,
       COALESCE(AVG(CASE WHEN m.dwell_ms > 0 AND (m.kind NOT IN ('view', 'click', 'presave') OR m.qualified = 1) THEN m.dwell_ms END), 0) AS avgDwellMs,
       COALESCE(AVG(CASE WHEN m.intent_score > 0 AND (m.kind NOT IN ('view', 'click', 'presave') OR m.qualified = 1) THEN m.intent_score END), 0) AS avgIntentScore,
       COUNT(DISTINCT CASE WHEN m.visitor_hash != '' AND (m.kind NOT IN ('view', 'click', 'presave') OR m.qualified = 1) THEN m.visitor_hash END) AS totalVisitors,
       COUNT(DISTINCT CASE WHEN m.visitor_hash != '' AND COALESCE(v.releases_count, 1) > 1 AND (m.kind NOT IN ('view', 'click', 'presave') OR m.qualified = 1) THEN m.visitor_hash END) AS repeatFans
     FROM metric_events m
     LEFT JOIN visitors v ON v.visitor_hash = m.visitor_hash
     WHERE m.link_id = ? AND m.day >= ?${filter.sql}`
  )
    .bind(linkId, startDay, ...filter.bindings)
    .first<{
      landingHits: number;
      verifiedViews: number;
      audioPlays: number;
      qualifiedTaps: number;
      appHandoffs: number;
      presaves: number;
      avgDwellMs: number;
      avgIntentScore: number;
      totalVisitors: number;
      repeatFans: number;
    }>();

  const totalVisitors = Number(row?.totalVisitors ?? 0);
  const repeatFans = Number(row?.repeatFans ?? 0);
  return {
    landingHits: Number(row?.landingHits ?? 0),
    verifiedViews: Number(row?.verifiedViews ?? 0),
    audioPlays: Number(row?.audioPlays ?? 0),
    qualifiedTaps: Number(row?.qualifiedTaps ?? 0),
    appHandoffs: Number(row?.appHandoffs ?? 0),
    presaves: Number(row?.presaves ?? 0),
    avgDwellMs: Number(row?.avgDwellMs ?? 0),
    avgIntentScore: Number(row?.avgIntentScore ?? 0),
    repeatFanRate: totalVisitors > 0 ? repeatFans / totalVisitors : 0
  };
}

export async function getTrafficQualityBreakdown(
  env: RuntimeEnv,
  linkId: string,
  days: number,
  filters?: AnalyticsFilters
): Promise<TrafficQualityBreakdown> {
  const startDay = startDayForRange(days);
  const filter = buildFilterClauses(filters);
  const row = await env.DB.prepare(
    `SELECT
       COALESCE(SUM(CASE WHEN traffic_quality = 'clean' OR traffic_quality = '' OR traffic_quality IS NULL THEN 1 ELSE 0 END), 0) AS clean,
       COALESCE(SUM(CASE WHEN traffic_quality = 'datacenter' THEN 1 ELSE 0 END), 0) AS datacenter,
       COALESCE(SUM(CASE WHEN traffic_quality = 'tz_mismatch' THEN 1 ELSE 0 END), 0) AS tzMismatch,
       COALESCE(SUM(CASE WHEN traffic_quality = 'gpc_limited' THEN 1 ELSE 0 END), 0) AS gpcLimited,
       COALESCE(SUM(CASE WHEN traffic_quality = 'eu_anon' THEN 1 ELSE 0 END), 0) AS euAnon,
       COUNT(*) AS total,
       COALESCE(SUM(CASE WHEN in_app_browser = 1 THEN 1 ELSE 0 END), 0) AS inAppBrowserCount
     FROM metric_events
     WHERE link_id = ? AND day >= ?${filter.sql}`
  )
    .bind(linkId, startDay, ...filter.bindings)
    .first<{
      clean: number;
      datacenter: number;
      tzMismatch: number;
      gpcLimited: number;
      euAnon: number;
      total: number;
      inAppBrowserCount: number;
    }>();

  const total = Number(row?.total ?? 0);
  const inAppBrowserCount = Number(row?.inAppBrowserCount ?? 0);
  return {
    clean: Number(row?.clean ?? 0),
    datacenter: Number(row?.datacenter ?? 0),
    tzMismatch: Number(row?.tzMismatch ?? 0),
    gpcLimited: Number(row?.gpcLimited ?? 0),
    euAnon: Number(row?.euAnon ?? 0),
    total,
    inAppBrowserCount,
    inAppBrowserShare: total > 0 ? inAppBrowserCount / total : 0
  };
}

export async function getSuperfanStats(env: RuntimeEnv, linkId: string, days: number): Promise<SuperfanStats> {
  const cutoffIso = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  try {
    const row = await env.DB.prepare(
      `SELECT
         COUNT(DISTINCT vr.visitor_hash) AS totalVisitors,
         COUNT(DISTINCT CASE WHEN COALESCE(v.releases_count, 1) > 1 THEN vr.visitor_hash END) AS repeatVisitors,
         COALESCE(AVG(COALESCE(v.releases_count, 1)), 0) AS avgReleasesTouched
       FROM visitor_releases vr
       LEFT JOIN visitors v ON v.visitor_hash = vr.visitor_hash
       WHERE vr.link_id = ? AND (vr.first_seen_at >= ? OR COALESCE(v.last_seen_at, vr.first_seen_at) >= ?)`
    )
      .bind(linkId, cutoffIso, cutoffIso)
      .first<{ totalVisitors: number; repeatVisitors: number; avgReleasesTouched: number }>();

    const totalVisitors = Number(row?.totalVisitors ?? 0);
    const repeatVisitors = Number(row?.repeatVisitors ?? 0);
    return {
      totalVisitors,
      repeatVisitors,
      repeatRate: totalVisitors > 0 ? repeatVisitors / totalVisitors : 0,
      avgReleasesTouched: totalVisitors > 0 ? Number(row?.avgReleasesTouched ?? 0) : 0
    };
  } catch {
    return {
      totalVisitors: 0,
      repeatVisitors: 0,
      repeatRate: 0,
      avgReleasesTouched: 0
    };
  }
}

export async function getStreamAttributionSummary(
  env: RuntimeEnv,
  link: SmartLink,
  days: number
): Promise<StreamAttributionSummary> {
  const empty: StreamAttributionSummary = {
    totalStreams: 0,
    totalSaves: 0,
    totalListeners: 0,
    totalRevenueUsd: 0,
    streamThroughRate: 0,
    revenuePerClick: 0,
    byCountry: []
  };

  const isrc = link.track?.isrc?.trim() || "";
  const releaseKey = link.release_key?.trim() || "";
  if (!isrc && !releaseKey) return empty;

  const startDay = startDayForRange(days);
  const matchClauses: string[] = [];
  const matchBindings: unknown[] = [];
  if (isrc) {
    matchClauses.push("isrc = ?");
    matchBindings.push(isrc);
  }
  if (releaseKey) {
    matchClauses.push("release_key = ?");
    matchBindings.push(releaseKey);
  }

  try {
    const [dspResult, clicksResult] = await Promise.all([
      env.DB.prepare(
        `SELECT country,
                COALESCE(SUM(streams), 0) AS streams,
                COALESCE(SUM(saves), 0) AS saves,
                COALESCE(SUM(listeners), 0) AS listeners,
                COALESCE(SUM(estimated_revenue_usd), 0) AS revenueUsd
         FROM dsp_stream_reports
         WHERE day >= ? AND (${matchClauses.join(" OR ")})
         GROUP BY country`
      )
        .bind(startDay, ...matchBindings)
        .all<{ country: string; streams: number; saves: number; listeners: number; revenueUsd: number }>(),
      env.DB.prepare(
        `SELECT country, COUNT(*) AS clicks
         FROM metric_events
         WHERE link_id = ? AND day >= ? AND kind IN ('click', 'presave') AND qualified = 1
         GROUP BY country`
      )
        .bind(link.id, startDay)
        .all<{ country: string; clicks: number }>()
    ]);

    let totalStreams = 0;
    let totalSaves = 0;
    let totalListeners = 0;
    let totalRevenueUsd = 0;
    let totalClicks = 0;

    const byCountryMap = new Map<string, { clicks: number; streams: number; saves: number; revenueUsd: number }>();

    for (const row of dspResult.results ?? []) {
      const streams = Number(row.streams ?? 0);
      const saves = Number(row.saves ?? 0);
      const listeners = Number(row.listeners ?? 0);
      const revenueUsd = Number(row.revenueUsd ?? 0);
      totalStreams += streams;
      totalSaves += saves;
      totalListeners += listeners;
      totalRevenueUsd += revenueUsd;

      const country = row.country?.trim().toUpperCase();
      if (country) {
        const entry = byCountryMap.get(country) ?? { clicks: 0, streams: 0, saves: 0, revenueUsd: 0 };
        entry.streams += streams;
        entry.saves += saves;
        entry.revenueUsd += revenueUsd;
        byCountryMap.set(country, entry);
      }
    }

    for (const row of clicksResult.results ?? []) {
      const clicks = Number(row.clicks ?? 0);
      totalClicks += clicks;
      const country = row.country?.trim().toUpperCase();
      if (country) {
        const entry = byCountryMap.get(country) ?? { clicks: 0, streams: 0, saves: 0, revenueUsd: 0 };
        entry.clicks += clicks;
        byCountryMap.set(country, entry);
      }
    }

    const byCountry: StreamAttributionCountryRow[] = [...byCountryMap.entries()]
      .map(([country, data]) => ({
        country,
        clicks: data.clicks,
        streams: data.streams,
        saves: data.saves,
        revenueUsd: data.revenueUsd,
        rpc: data.clicks > 0 ? data.revenueUsd / data.clicks : 0
      }))
      .sort((a, b) => b.streams - a.streams || b.clicks - a.clicks);

    return {
      totalStreams,
      totalSaves,
      totalListeners,
      totalRevenueUsd,
      streamThroughRate: totalClicks > 0 ? totalStreams / totalClicks : 0,
      revenuePerClick: totalClicks > 0 ? totalRevenueUsd / totalClicks : 0,
      byCountry
    };
  } catch {
    return empty;
  }
}

export async function getCatalogOverview(env: RuntimeEnv, days: number): Promise<CatalogOverview> {
  const startDay = startDayForRange(days);

  const [totalsRow, countriesResult, countryPlatformsResult, citiesResult, cityPlatformsResult, platformsResult] =
    await Promise.all([
      env.DB.prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN kind = 'view' AND qualified = 1 THEN 1 ELSE 0 END), 0) AS totalViews,
           COALESCE(SUM(CASE WHEN kind IN ('click', 'presave') AND qualified = 1 THEN 1 ELSE 0 END), 0) AS totalClicks,
           COALESCE(SUM(CASE WHEN (kind = 'presave' AND qualified = 1) OR kind = 'subscribe' THEN 1 ELSE 0 END), 0) AS totalPresaves,
           COALESCE(SUM(CASE WHEN (kind = 'audio_play' OR audio_played = 1) AND (kind NOT IN ('view', 'click', 'presave') OR qualified = 1) THEN 1 ELSE 0 END), 0) AS totalAudioPlays,
           COALESCE(SUM(CASE WHEN handoff_status = 'app_opened' AND (kind NOT IN ('view', 'click', 'presave') OR qualified = 1) THEN 1 ELSE 0 END), 0) AS totalAppHandoffs
         FROM metric_events
         WHERE day >= ?`
      )
        .bind(startDay)
        .first<{
          totalViews: number;
          totalClicks: number;
          totalPresaves: number;
          totalAudioPlays: number;
          totalAppHandoffs: number;
        }>(),
      env.DB.prepare(
        `SELECT
           m.country AS country,
           AVG(m.latitude) AS latitude,
           AVG(m.longitude) AS longitude,
           COALESCE(SUM(CASE WHEN m.kind = 'view' AND m.qualified = 1 THEN 1 ELSE 0 END), 0) AS views,
           COUNT(DISTINCT CASE WHEN m.visitor_hash != '' AND (m.kind NOT IN ('view', 'click', 'presave') OR m.qualified = 1) THEN m.visitor_hash END) AS uniqueVisitors,
           COALESCE(SUM(CASE WHEN m.kind IN ('click', 'presave') AND m.qualified = 1 THEN 1 ELSE 0 END), 0) AS clicks,
           COALESCE(SUM(CASE WHEN (m.kind = 'presave' AND m.qualified = 1) OR m.kind = 'subscribe' THEN 1 ELSE 0 END), 0) AS presaves,
           COALESCE(SUM(CASE WHEN (m.kind = 'audio_play' OR m.audio_played = 1) AND (m.kind NOT IN ('view', 'click', 'presave') OR m.qualified = 1) THEN 1 ELSE 0 END), 0) AS audioPlays,
           COALESCE(SUM(CASE WHEN m.handoff_status = 'app_opened' AND (m.kind NOT IN ('view', 'click', 'presave') OR m.qualified = 1) THEN 1 ELSE 0 END), 0) AS appHandoffs,
           COALESCE(AVG(CASE WHEN m.intent_score > 0 AND (m.kind NOT IN ('view', 'click', 'presave') OR m.qualified = 1) THEN m.intent_score END), 0) AS avgIntentScore,
           COUNT(DISTINCT CASE WHEN m.visitor_hash != '' AND COALESCE(v.releases_count, 1) > 1 AND (m.kind NOT IN ('view', 'click', 'presave') OR m.qualified = 1) THEN m.visitor_hash END) AS repeatFans
         FROM metric_events m
         LEFT JOIN visitors v ON v.visitor_hash = m.visitor_hash
         WHERE m.day >= ? AND m.country != ''
         GROUP BY m.country
         ORDER BY clicks DESC, views DESC
         LIMIT 20`
      )
        .bind(startDay)
        .all<RawGeoAggRow>(),
      env.DB.prepare(
        `SELECT country, platform, COUNT(*) AS cnt
         FROM metric_events
         WHERE day >= ? AND country != '' AND platform != '' AND kind IN ('click', 'presave') AND qualified = 1
         GROUP BY country, platform
         ORDER BY cnt DESC`
      )
        .bind(startDay)
        .all<{ country: string; platform: string; cnt: number }>(),
      env.DB.prepare(
        `SELECT
           m.country AS country,
           m.region AS region,
           m.city AS city,
           MAX(m.metro_code) AS metroCode,
           AVG(m.latitude) AS latitude,
           AVG(m.longitude) AS longitude,
           COALESCE(SUM(CASE WHEN m.kind = 'view' AND m.qualified = 1 THEN 1 ELSE 0 END), 0) AS views,
           COUNT(DISTINCT CASE WHEN m.visitor_hash != '' AND (m.kind NOT IN ('view', 'click', 'presave') OR m.qualified = 1) THEN m.visitor_hash END) AS uniqueVisitors,
           COALESCE(SUM(CASE WHEN m.kind IN ('click', 'presave') AND m.qualified = 1 THEN 1 ELSE 0 END), 0) AS clicks,
           COALESCE(SUM(CASE WHEN (m.kind = 'presave' AND m.qualified = 1) OR m.kind = 'subscribe' THEN 1 ELSE 0 END), 0) AS presaves,
           COALESCE(SUM(CASE WHEN (m.kind = 'audio_play' OR m.audio_played = 1) AND (m.kind NOT IN ('view', 'click', 'presave') OR m.qualified = 1) THEN 1 ELSE 0 END), 0) AS audioPlays,
           COALESCE(SUM(CASE WHEN m.handoff_status = 'app_opened' AND (m.kind NOT IN ('view', 'click', 'presave') OR m.qualified = 1) THEN 1 ELSE 0 END), 0) AS appHandoffs,
           COALESCE(AVG(CASE WHEN m.intent_score > 0 AND (m.kind NOT IN ('view', 'click', 'presave') OR m.qualified = 1) THEN m.intent_score END), 0) AS avgIntentScore,
           COUNT(DISTINCT CASE WHEN m.visitor_hash != '' AND COALESCE(v.releases_count, 1) > 1 AND (m.kind NOT IN ('view', 'click', 'presave') OR m.qualified = 1) THEN m.visitor_hash END) AS repeatFans
         FROM metric_events m
         LEFT JOIN visitors v ON v.visitor_hash = m.visitor_hash
         WHERE m.day >= ? AND m.city != ''
         GROUP BY m.country, m.region, m.city
         ORDER BY clicks DESC, views DESC
         LIMIT 20`
      )
        .bind(startDay)
        .all<RawGeoAggRow>(),
      env.DB.prepare(
        `SELECT country, region, city, platform, COUNT(*) AS cnt
         FROM metric_events
         WHERE day >= ? AND city != '' AND platform != '' AND kind IN ('click', 'presave') AND qualified = 1
         GROUP BY country, region, city, platform
         ORDER BY cnt DESC`
      )
        .bind(startDay)
        .all<{ country: string; region: string; city: string; platform: string; cnt: number }>(),
      env.DB.prepare(
        `SELECT platform, COUNT(*) AS clicks
         FROM metric_events
         WHERE day >= ? AND kind IN ('click', 'presave') AND qualified = 1 AND platform != ''
         GROUP BY platform
         ORDER BY clicks DESC`
      )
        .bind(startDay)
        .all<PlatformClicks>()
    ]);

  let totalViews = Number(totalsRow?.totalViews ?? 0);
  let totalClicks = Number(totalsRow?.totalClicks ?? 0);
  let totalPresaves = Number(totalsRow?.totalPresaves ?? 0);
  const totalAudioPlays = Number(totalsRow?.totalAudioPlays ?? 0);
  const totalAppHandoffs = Number(totalsRow?.totalAppHandoffs ?? 0);
  let topPlatforms = platformsResult.results ?? [];

  // Fallback to daily_metrics when metric_events has no rows in range (e.g. legacy aggregated rows)
  if (totalViews === 0 && totalClicks === 0 && totalPresaves === 0) {
    const [dailyTotals, dailyPlatforms] = await Promise.all([
      env.DB.prepare(
        `SELECT COALESCE(SUM(views), 0) AS views, COALESCE(SUM(clicks), 0) AS clicks, COALESCE(SUM(presaves), 0) AS presaves
         FROM daily_metrics WHERE day >= ?`
      )
        .bind(startDay)
        .first<{ views: number; clicks: number; presaves: number }>(),
      env.DB.prepare(
        `SELECT platform, COALESCE(SUM(clicks), 0) + COALESCE(SUM(presaves), 0) AS clicks
         FROM daily_metrics WHERE day >= ? AND platform != ''
         GROUP BY platform ORDER BY clicks DESC`
      )
        .bind(startDay)
        .all<PlatformClicks>()
    ]);
    totalViews = Number(dailyTotals?.views ?? 0);
    totalClicks = Number(dailyTotals?.clicks ?? 0);
    totalPresaves = Number(dailyTotals?.presaves ?? 0);
    if (topPlatforms.length === 0) topPlatforms = dailyPlatforms.results ?? [];
  }

  const topPlatformByCountry = new Map<string, string>();
  for (const row of countryPlatformsResult.results ?? []) {
    if (!topPlatformByCountry.has(row.country)) topPlatformByCountry.set(row.country, row.platform);
  }
  const topPlatformByCity = new Map<string, string>();
  for (const row of cityPlatformsResult.results ?? []) {
    const key = `${row.country}|${row.region}|${row.city}`;
    if (!topPlatformByCity.has(key)) topPlatformByCity.set(key, row.platform);
  }

  return {
    totalViews,
    totalClicks,
    totalPresaves,
    totalAudioPlays,
    totalAppHandoffs,
    globalCtr: totalViews > 0 ? totalClicks / totalViews : 0,
    topCountries: (countriesResult.results ?? []).map((row) =>
      mapRawGeoRow(row, topPlatformByCountry.get(row.country) ?? "")
    ),
    topCities: (citiesResult.results ?? []).map((row) =>
      mapRawGeoRow(row, topPlatformByCity.get(`${row.country}|${row.region ?? ""}|${row.city ?? ""}`) ?? "")
    ),
    topPlatforms
  };
}

export async function getUtmBreakdown(
  env: RuntimeEnv,
  linkId: string,
  days: number,
  filters?: AnalyticsFilters
): Promise<UtmBreakdownRow[]> {
  const startDay = startDayForRange(days);
  const filter = buildFilterClauses(filters);
  const result = await env.DB.prepare(
    `SELECT utm_source, utm_campaign, COUNT(*) AS count
     FROM metric_events
     WHERE link_id = ? AND day >= ? AND (utm_source != '' OR utm_campaign != '') AND (kind NOT IN ('view', 'click', 'presave') OR qualified = 1)${filter.sql}
     GROUP BY utm_source, utm_campaign
     ORDER BY count DESC`
  )
    .bind(linkId, startDay, ...filter.bindings)
    .all<{ utm_source: string; utm_campaign: string; count: number }>();

  const rows = result.results ?? [];
  const total = rows.reduce((sum, row) => sum + row.count, 0);
  return rows.map((row) => ({
    utm_source: row.utm_source || "—",
    utm_campaign: row.utm_campaign || "—",
    count: row.count,
    share: total > 0 ? row.count / total : 0
  }));
}

export async function getDeviceBreakdown(
  env: RuntimeEnv,
  linkId: string,
  days: number,
  filters?: AnalyticsFilters
): Promise<AnalyticsBreakdownRow[]> {
  return getSingleColumnBreakdown(env, linkId, days, "device_type", filters);
}

export async function getBrowserBreakdown(
  env: RuntimeEnv,
  linkId: string,
  days: number,
  filters?: AnalyticsFilters
): Promise<AnalyticsBreakdownRow[]> {
  return getSingleColumnBreakdown(env, linkId, days, "browser_name", filters);
}

export async function getOsBreakdown(
  env: RuntimeEnv,
  linkId: string,
  days: number,
  filters?: AnalyticsFilters
): Promise<AnalyticsBreakdownRow[]> {
  return getSingleColumnBreakdown(env, linkId, days, "os_name", filters);
}

async function getSingleColumnBreakdown(
  env: RuntimeEnv,
  linkId: string,
  days: number,
  column: "device_type" | "browser_name" | "os_name",
  filters?: AnalyticsFilters
): Promise<AnalyticsBreakdownRow[]> {
  const startDay = startDayForRange(days);
  const filter = buildFilterClauses(filters);
  const result = await env.DB.prepare(
    `SELECT ${column} AS label, COUNT(*) AS count
     FROM metric_events
     WHERE link_id = ? AND day >= ? AND ${column} != '' AND (kind NOT IN ('view', 'click', 'presave') OR qualified = 1)${filter.sql}
     GROUP BY ${column}
     ORDER BY count DESC`
  )
    .bind(linkId, startDay, ...filter.bindings)
    .all<{ label: string; count: number }>();

  return withShares(result.results ?? []);
}

function withShares(rows: Array<{ label: string; count: number }>): AnalyticsBreakdownRow[] {
  const total = rows.reduce((sum, row) => sum + row.count, 0);
  return rows.map((row) => ({
    label: row.label,
    count: row.count,
    share: total > 0 ? row.count / total : 0
  }));
}

export async function getUniqueVisitors(
  env: RuntimeEnv,
  linkId: string,
  days: number,
  filters?: AnalyticsFilters
): Promise<number> {
  const startDay = startDayForRange(days);
  const filter = buildFilterClauses(filters);
  const row = await env.DB.prepare(
    `SELECT COUNT(DISTINCT visitor_hash) AS count
     FROM metric_events
     WHERE link_id = ? AND day >= ? AND visitor_hash != '' AND (kind NOT IN ('view', 'click', 'presave') OR qualified = 1)${filter.sql}`
  )
    .bind(linkId, startDay, ...filter.bindings)
    .first<{ count: number }>();
  return row?.count ?? 0;
}

export async function getFunnelStats(
  env: RuntimeEnv,
  linkId: string,
  days: number,
  filters?: AnalyticsFilters
): Promise<FunnelStats> {
  const startDay = startDayForRange(days);
  const filter = buildFilterClauses(filters);
  const row = await env.DB.prepare(
    `SELECT
       COALESCE(SUM(CASE WHEN kind = 'view' AND qualified = 1 THEN 1 ELSE 0 END), 0) AS pageViews,
       COALESCE(SUM(CASE WHEN kind IN ('click', 'presave') AND qualified = 1 THEN 1 ELSE 0 END), 0) AS viewContents
     FROM metric_events
     WHERE link_id = ? AND day >= ?${filter.sql}`
  )
    .bind(linkId, startDay, ...filter.bindings)
    .first<{ pageViews: number; viewContents: number }>();
  const pageViews = row?.pageViews ?? 0;
  const viewContents = row?.viewContents ?? 0;
  return { pageViews, viewContents, tapRate: pageViews > 0 ? viewContents / pageViews : 0 };
}

export async function getHourlyTimeseries(
  env: RuntimeEnv,
  linkId: string,
  hours: number,
  filters?: AnalyticsFilters
): Promise<TimeseriesPoint[]> {
  const now = new Date();
  const currentHourMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), now.getUTCHours());
  const startMs = currentHourMs - (hours - 1) * 3_600_000;
  const cutoffIso = new Date(startMs).toISOString();
  const startBucket = cutoffIso.slice(0, 13);
  const filter = buildFilterClauses(filters);

  let rows: Array<{ bucket: string; views: number; clicks: number; presaves: number }>;
  if (!filter.active) {
    // Single round-trip: reads pre-aggregated rollup_hourly when populated, and falls back
    // to indexed metric_events (link_id, created_at) when rollup_hourly has no rows for the window.
    const result = await env.DB.prepare(
      `SELECT hour_bucket AS bucket, views, clicks, presaves
       FROM rollup_hourly
       WHERE link_id = ? AND hour_bucket >= ?
       UNION ALL
       SELECT substr(created_at, 1, 13) AS bucket,
              COALESCE(SUM(CASE WHEN kind = 'view' AND qualified = 1 THEN 1 ELSE 0 END), 0) AS views,
              COALESCE(SUM(CASE WHEN kind IN ('click', 'presave') AND qualified = 1 THEN 1 ELSE 0 END), 0) AS clicks,
              COALESCE(SUM(CASE WHEN kind = 'presave' AND qualified = 1 THEN 1 ELSE 0 END), 0) AS presaves
       FROM metric_events
       WHERE link_id = ? AND created_at >= ?
         AND NOT EXISTS (SELECT 1 FROM rollup_hourly WHERE link_id = ? AND hour_bucket >= ?)
       GROUP BY bucket
       ORDER BY bucket ASC`
    )
      .bind(linkId, startBucket, linkId, cutoffIso, linkId, startBucket)
      .all<{ bucket: string; views: number; clicks: number; presaves: number }>();
    rows = result.results ?? [];
  } else {
    const result = await env.DB.prepare(
      `SELECT substr(created_at, 1, 13) AS bucket,
              COALESCE(SUM(CASE WHEN kind = 'view' AND qualified = 1 THEN 1 ELSE 0 END), 0) AS views,
              COALESCE(SUM(CASE WHEN kind IN ('click', 'presave') AND qualified = 1 THEN 1 ELSE 0 END), 0) AS clicks,
              COALESCE(SUM(CASE WHEN kind = 'presave' AND qualified = 1 THEN 1 ELSE 0 END), 0) AS presaves
       FROM metric_events
       WHERE link_id = ? AND created_at >= ?${filter.sql}
       GROUP BY bucket
       ORDER BY bucket ASC`
    )
      .bind(linkId, cutoffIso, ...filter.bindings)
      .all<{ bucket: string; views: number; clicks: number; presaves: number }>();
    rows = result.results ?? [];
  }

  const byBucket = new Map(rows.map((row) => [row.bucket, row]));
  const points: TimeseriesPoint[] = [];
  for (let index = 0; index < hours; index += 1) {
    const bucket = new Date(startMs + index * 3_600_000).toISOString().slice(0, 13);
    const row = byBucket.get(bucket);
    points.push({ day: bucket, views: row?.views ?? 0, clicks: row?.clicks ?? 0, presaves: row?.presaves ?? 0 });
  }
  return points;
}

export async function getHourHeatmap(
  env: RuntimeEnv,
  linkId: string,
  days: number,
  filters?: AnalyticsFilters
): Promise<HourHeatmap> {
  const startDay = startDayForRange(days);
  const filter = buildFilterClauses(filters);
  const result = await env.DB.prepare(
    `SELECT CAST(strftime('%w', substr(created_at, 1, 10)) AS INTEGER) AS weekday,
            CAST(substr(created_at, 12, 2) AS INTEGER) AS hour,
            COUNT(*) AS count
     FROM metric_events
     WHERE link_id = ? AND day >= ? AND kind IN ('click', 'presave') AND qualified = 1${filter.sql}
     GROUP BY weekday, hour`
  )
    .bind(linkId, startDay, ...filter.bindings)
    .all<{ weekday: number; hour: number; count: number }>();

  const cells = (result.results ?? []).map((row) => ({ weekday: row.weekday, hour: row.hour, count: row.count }));
  return {
    cells,
    max: cells.reduce((peak, cell) => Math.max(peak, cell.count), 0),
    total: cells.reduce((sum, cell) => sum + cell.count, 0)
  };
}

// Whitelisted columns for attribution breakdowns — never interpolate user input here.
const EVENT_BREAKDOWN_COLUMNS = ["utm_campaign", "ad_id", "adset_id", "placement", "city"] as const;
type EventBreakdownColumn = typeof EVENT_BREAKDOWN_COLUMNS[number];

async function getEventBreakdown(
  env: RuntimeEnv,
  linkId: string,
  days: number,
  column: EventBreakdownColumn,
  filters?: AnalyticsFilters
): Promise<AnalyticsBreakdownRow[]> {
  const startDay = startDayForRange(days);
  const filter = buildFilterClauses(filters);
  const result = await env.DB.prepare(
    `SELECT ${column} AS label, COUNT(*) AS count
     FROM metric_events
     WHERE link_id = ? AND day >= ? AND kind IN ('click', 'presave') AND qualified = 1 AND ${column} != ''${filter.sql}
     GROUP BY ${column}
     ORDER BY count DESC`
  )
    .bind(linkId, startDay, ...filter.bindings)
    .all<{ label: string; count: number }>();
  return withShares(result.results ?? []);
}

export function getCampaignBreakdown(
  env: RuntimeEnv,
  linkId: string,
  days: number,
  filters?: AnalyticsFilters
): Promise<AnalyticsBreakdownRow[]> {
  return getEventBreakdown(env, linkId, days, "utm_campaign", filters);
}

export interface LinkCampaignAttributionRow {
  campaignKey: string;
  campaignId: string;
  nameHint: string;
  count: number;
}

export async function getLinkCampaignAttribution(
  env: RuntimeEnv,
  linkId: string,
  days: number,
  filters?: AnalyticsFilters
): Promise<LinkCampaignAttributionRow[]> {
  const startDay = startDayForRange(days);
  const filter = buildFilterClauses(filters);
  const result = await env.DB.prepare(
    `SELECT
       COALESCE(NULLIF(campaign_id, ''), NULLIF(utm_campaign, '')) AS campaign_key,
       MAX(CASE WHEN campaign_id != '' THEN campaign_id ELSE '' END) AS campaign_id,
       MAX(utm_campaign) AS utm_campaign,
       COUNT(*) AS count
     FROM metric_events
     WHERE link_id = ? AND day >= ? AND kind IN ('click', 'presave') AND qualified = 1
       AND (campaign_id != '' OR utm_campaign != '')${filter.sql}
     GROUP BY campaign_key
     ORDER BY count DESC`
  )
    .bind(linkId, startDay, ...filter.bindings)
    .all<{ campaign_key: string; campaign_id: string; utm_campaign: string; count: number }>();

  return (result.results ?? []).map((row) => {
    const utm = row.utm_campaign?.trim() ?? "";
    const campaignId = row.campaign_id?.trim() ?? "";
    const numericUtm = /^\d{5,}$/.test(utm);
    return {
      campaignKey: row.campaign_key,
      campaignId: campaignId || (numericUtm ? utm : ""),
      nameHint: utm && !numericUtm ? utm : "",
      count: row.count
    };
  });
}

export function getAdBreakdown(
  env: RuntimeEnv,
  linkId: string,
  days: number,
  filters?: AnalyticsFilters
): Promise<AnalyticsBreakdownRow[]> {
  return getEventBreakdown(env, linkId, days, "ad_id", filters);
}

export function getPlacementBreakdown(
  env: RuntimeEnv,
  linkId: string,
  days: number,
  filters?: AnalyticsFilters
): Promise<AnalyticsBreakdownRow[]> {
  return getEventBreakdown(env, linkId, days, "placement", filters);
}

export function getCityBreakdown(
  env: RuntimeEnv,
  linkId: string,
  days: number,
  filters?: AnalyticsFilters
): Promise<AnalyticsBreakdownRow[]> {
  return getEventBreakdown(env, linkId, days, "city", filters);
}

export async function getReferrerBreakdown(
  env: RuntimeEnv,
  linkId: string,
  days: number,
  filters?: AnalyticsFilters
): Promise<AnalyticsBreakdownRow[]> {
  const startDay = startDayForRange(days);
  const filter = buildFilterClauses(filters);
  const result = await env.DB.prepare(
    `SELECT referrer AS label, COUNT(*) AS count
     FROM metric_events
     WHERE link_id = ? AND day >= ? AND kind IN ('click', 'presave') AND qualified = 1 AND referrer != ''${filter.sql}
     GROUP BY referrer`
  )
    .bind(linkId, startDay, ...filter.bindings)
    .all<{ label: string; count: number }>();

  const byHost = new Map<string, number>();
  for (const row of result.results ?? []) {
    const host = referrerHost(row.label);
    byHost.set(host, (byHost.get(host) ?? 0) + row.count);
  }
  const rows = [...byHost.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count);
  return withShares(rows);
}

export interface LabelStatsExportRow {
  linkId: string;
  slug: string;
  releaseKey: string | null;
  upc: string | null;
  isrc: string | null;
  platform: string;
  qualifiedClicks: number;
  uniqueVisitors: number;
  rawTaps: number;
}

export interface LabelGeoStatsExportRow {
  linkId: string;
  slug: string;
  releaseKey: string | null;
  upc: string | null;
  isrc: string | null;
  country: string;
  platform: string;
  qualifiedClicks: number;
  uniqueVisitors: number;
  rawTaps: number;
  audioPlays: number;
  appHandoffs: number;
}

export async function exportLabelStats(env: RuntimeEnv, days = 30): Promise<LabelStatsExportRow[]> {
  const startDay = startDayForRange(days);
  const result = await env.DB.prepare(
    `SELECT
       l.id AS linkId,
       l.slug AS slug,
       l.release_key AS releaseKey,
       l.upc AS upc,
       t.isrc AS isrc,
       m.platform AS platform,
       COUNT(*) AS qualifiedClicks,
       COUNT(DISTINCT CASE WHEN m.visitor_hash != '' THEN m.visitor_hash END) AS uniqueVisitors,
       COALESCE(SUM(m.taps), COUNT(*)) AS rawTaps
     FROM metric_events m
     JOIN links l ON l.id = m.link_id
     JOIN tracks t ON t.id = l.track_id
     WHERE m.day >= ? AND m.kind IN ('click', 'presave') AND m.qualified = 1
     GROUP BY l.id, l.slug, l.release_key, l.upc, t.isrc, m.platform
     ORDER BY qualifiedClicks DESC`
  )
    .bind(startDay)
    .all<LabelStatsExportRow>();
  return result.results ?? [];
}

export async function exportLabelGeoStats(env: RuntimeEnv, days = 30): Promise<LabelGeoStatsExportRow[]> {
  const startDay = startDayForRange(days);
  const result = await env.DB.prepare(
    `SELECT
       l.id AS linkId,
       l.slug AS slug,
       l.release_key AS releaseKey,
       l.upc AS upc,
       t.isrc AS isrc,
       m.country AS country,
       m.platform AS platform,
       COUNT(*) AS qualifiedClicks,
       COUNT(DISTINCT CASE WHEN m.visitor_hash != '' THEN m.visitor_hash END) AS uniqueVisitors,
       COALESCE(SUM(m.taps), COUNT(*)) AS rawTaps,
       COALESCE(SUM(CASE WHEN m.audio_played = 1 THEN 1 ELSE 0 END), 0) AS audioPlays,
       COALESCE(SUM(CASE WHEN m.handoff_status = 'app_opened' THEN 1 ELSE 0 END), 0) AS appHandoffs
     FROM metric_events m
     JOIN links l ON l.id = m.link_id
     JOIN tracks t ON t.id = l.track_id
     WHERE m.day >= ? AND m.kind IN ('click', 'presave') AND m.qualified = 1 AND m.country != ''
     GROUP BY l.id, l.slug, l.release_key, l.upc, t.isrc, m.country, m.platform
     ORDER BY qualifiedClicks DESC`
  )
    .bind(startDay)
    .all<LabelGeoStatsExportRow>();
  return result.results ?? [];
}

export function referrerHost(referrer: string): string {
  try {
    return new URL(referrer).hostname.replace(/^www\./, "");
  } catch {
    return referrer.slice(0, 40) || "direct";
  }
}

function smoothLinePath(coords: Array<{ x: number; y: number }>): string {
  if (coords.length === 0) return "";
  if (coords.length === 1) return `M${coords[0].x.toFixed(2)},${coords[0].y.toFixed(2)}`;

  let path = `M${coords[0].x.toFixed(2)},${coords[0].y.toFixed(2)}`;
  for (let index = 0; index < coords.length - 1; index += 1) {
    const current = coords[index];
    const next = coords[index + 1];
    const controlX = (current.x + next.x) / 2;
    path += ` C${controlX.toFixed(2)},${current.y.toFixed(2)} ${controlX.toFixed(2)},${next.y.toFixed(2)} ${next.x.toFixed(2)},${next.y.toFixed(2)}`;
  }
  return path;
}

function areaPathFromLine(linePath: string, baselineY: number, endX: number): string {
  if (!linePath) return "";
  return `${linePath} L${endX.toFixed(2)},${baselineY.toFixed(2)} Z`;
}

function formatTick(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 10_000) return `${(value / 1_000).toFixed(0)}k`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(Math.round(value));
}

function formatDayLabel(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

function formatHourLabel(bucket: string): string {
  const date = new Date(`${bucket}:00:00Z`);
  if (Number.isNaN(date.getTime())) return bucket;
  return date.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", timeZone: "UTC" });
}

export function buildDualSeriesChart(
  points: TimeseriesPoint[],
  { width = 640, height = 240, labelFormat = "day" }: { width?: number; height?: number; labelFormat?: "day" | "hour" } = {}
): DualSeriesChart {
  const formatLabel = labelFormat === "hour" ? formatHourLabel : formatDayLabel;
  // Room for y-labels, peak markers, and x-labels without clipping at the viewBox edge.
  const padding = { top: 18, right: 16, bottom: 34, left: 44 };
  const plotWidth = Math.max(width - padding.left - padding.right, 1);
  const plotHeight = Math.max(height - padding.top - padding.bottom, 1);
  const baselineY = padding.top + plotHeight;
  const maxValue = Math.max(...points.map((point) => Math.max(point.views, point.clicks)), 1);
  const step = points.length > 1 ? plotWidth / (points.length - 1) : 0;
  // Keep peaks slightly inside the plot so stroke + hover dots never kiss the top edge.
  const peakInset = Math.min(6, plotHeight * 0.04);

  const markers: ChartMarker[] = points.map((point, index) => {
    const prior = index > 0 ? points[index - 1] : null;
    const x = padding.left + index * step;
    const viewsY = padding.top + peakInset + (plotHeight - peakInset) - (point.views / maxValue) * (plotHeight - peakInset);
    const clicksY = padding.top + peakInset + (plotHeight - peakInset) - (point.clicks / maxValue) * (plotHeight - peakInset);
    return {
      x,
      viewsY,
      clicksY,
      day: point.day,
      label: formatLabel(point.day),
      views: point.views,
      clicks: point.clicks,
      presaves: point.presaves,
      tapRate: point.views > 0 ? point.clicks / point.views : 0,
      priorViews: prior?.views ?? null,
      priorClicks: prior?.clicks ?? null,
      deltaViews: prior !== null ? point.views - prior.views : null,
      deltaClicks: prior !== null ? point.clicks - prior.clicks : null
    };
  });

  const viewsCoords = markers.map((marker) => ({ x: marker.x, y: marker.viewsY }));
  const clicksCoords = markers.map((marker) => ({ x: marker.x, y: marker.clicksY }));
  const viewsLine = smoothLinePath(viewsCoords);
  const clicksLine = smoothLinePath(clicksCoords);
  const endX = padding.left + plotWidth;

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((ratio) => {
    const value = maxValue * ratio;
    const y = padding.top + peakInset + (plotHeight - peakInset) - ratio * (plotHeight - peakInset);
    return { y, value, label: formatTick(value) };
  });

  // Fewer labels on dense ranges so day/hour text doesn't collide or overhang.
  const targetLabels = labelFormat === "hour" ? 5 : points.length <= 8 ? points.length : 6;
  const labelEvery = Math.max(1, Math.ceil(points.length / targetLabels));
  const xTicks = markers
    .filter((_, index) => index % labelEvery === 0 || index === markers.length - 1)
    .map((marker, _i, selected) => {
      const isFirst = marker.x === selected[0]?.x;
      const isLast = marker.x === selected[selected.length - 1]?.x;
      const anchor: "start" | "middle" | "end" = isFirst ? "start" : isLast ? "end" : "middle";
      return { x: marker.x, label: marker.label, anchor };
    });

  return {
    width,
    height,
    plotWidth,
    plotHeight,
    padding,
    viewsArea: areaPathFromLine(viewsLine, baselineY, endX),
    clicksArea: areaPathFromLine(clicksLine, baselineY, endX),
    viewsLine,
    clicksLine,
    yTicks,
    xTicks,
    markers
  };
}

export function sparklinePath(points: TimeseriesPoint[], width = 80, height = 24): string {
  const values = points.map((point) => point.views + point.clicks);
  const max = Math.max(...values, 1);
  if (points.length === 0) return "";
  const step = points.length > 1 ? width / (points.length - 1) : 0;
  const coords = values.map((value, index) => ({
    x: index * step,
    y: height - (value / max) * height
  }));
  return smoothLinePath(coords);
}

export function barChartBars(points: TimeseriesPoint[], width = 600, height = 120): Array<{ x: number; y: number; w: number; h: number; day: string }> {
  const values = points.map((point) => point.views + point.clicks);
  const max = Math.max(...values, 1);
  const barWidth = width / Math.max(points.length, 1);
  const gap = Math.min(2, barWidth * 0.15);
  return points.map((point, index) => {
    const value = point.views + point.clicks;
    const h = (value / max) * height;
    return {
      x: index * barWidth + gap / 2,
      y: height - h,
      w: Math.max(barWidth - gap, 1),
      h,
      day: point.day
    };
  });
}

import type { APIContext, APIRoute } from "astro";
import {
  countSentCapiByEventName,
  countSentCapiConversions,
  getCapiDeliveryStats,
  listCapiLogsByLink
} from "@lib/capi-log";
import { getLinkById } from "@lib/db";
import { resolveClickEventName } from "@lib/effective-mode";
import { json, notFound } from "@lib/http";
import {
  buildCampaignPerformance,
  getMetaAdsInsights,
  resolveCampaignNames,
  type MetaAdsInsights
} from "@lib/meta-ads-insights";
import { getMetaDatasetQuality, type MetaDatasetQuality } from "@lib/meta-quality";
import { defer, getRuntimeEnv, requireAdmin, type RuntimeEnv } from "@lib/runtime";
import { getMetaAccessToken, getMetaAdAccountId, getMetaCurrency, getMetaPixelId } from "@lib/settings";
import {
  getAdBreakdown,
  getAttributionSankey,
  getBrowserBreakdown,
  getCampaignBreakdown,
  getCityConversionBreakdown,
  getConversionFunnel,
  getDeviceBreakdown,
  getFunnelStats,
  getGeoConversionBreakdown,
  getHourHeatmap,
  getHourlyTimeseries,
  getLinkCampaignAttribution,
  getLinkTimeseries,
  getOsBreakdown,
  getPlacementBreakdown,
  getPlatformClicks,
  getReferrerBreakdown,
  getSourceFunnelBreakdown,
  getStreamAttributionSummary,
  getSuperfanStats,
  getTrafficQualityBreakdown,
  getUniqueTimeseries,
  getUniqueVisitors,
  type AnalyticsFilters,
  type FunnelGroupBy,
  type SourceFunnelRow
} from "@lib/stats";

const META_SWR_FRESH_MS = 5 * 60 * 1000;
const META_SWR_KV_TTL_SECONDS = 3600;

interface SwrEnvelope<T> {
  fetchedAt: number;
  value: T;
}

async function getKvSwr<T>(
  context: Pick<APIContext, "locals">,
  env: RuntimeEnv,
  cacheKey: string,
  loader: () => Promise<T>
): Promise<T> {
  const kv = env.LINK_CACHE;
  const canUseKv = Boolean(kv && typeof kv.get === "function" && typeof kv.put === "function");

  if (canUseKv) {
    try {
      const raw = await kv.get(cacheKey);
      if (raw) {
        const envelope = JSON.parse(raw) as SwrEnvelope<T>;
        if (envelope && typeof envelope.fetchedAt === "number") {
          const isStale = Date.now() - envelope.fetchedAt >= META_SWR_FRESH_MS;
          if (isStale) {
            defer(
              context,
              loader()
                .then((fresh) =>
                  kv.put(cacheKey, JSON.stringify({ fetchedAt: Date.now(), value: fresh }), {
                    expirationTtl: META_SWR_KV_TTL_SECONDS
                  })
                )
                .catch(() => {})
            );
          }
          return envelope.value;
        }
      }
    } catch {
      // fall through to direct load
    }
  }

  const fresh = await loader();
  if (canUseKv) {
    try {
      await kv.put(cacheKey, JSON.stringify({ fetchedAt: Date.now(), value: fresh }), {
        expirationTtl: META_SWR_KV_TTL_SECONDS
      });
    } catch {
      // non-fatal KV cache failure
    }
  }
  return fresh;
}

const FUNNEL_GROUPS = new Set<FunnelGroupBy>(["source", "campaign", "ad", "placement", "country"]);

function parseFunnelGroup(raw: string | null): FunnelGroupBy {
  const normalized = raw?.trim().toLowerCase() as FunnelGroupBy;
  return FUNNEL_GROUPS.has(normalized) ? normalized : "source";
}

function parseFilters(params: URLSearchParams): AnalyticsFilters {
  const country = params.get("country")?.trim().toUpperCase() || undefined;
  const city = params.get("city")?.trim() || undefined;
  const platform = params.get("platform")?.trim().toLowerCase() || undefined;
  const campaign = params.get("campaign")?.trim() || undefined;
  const quality = params.get("quality")?.trim().toLowerCase() || undefined;
  const source = params.get("source")?.trim().toLowerCase() || undefined;
  return { country, city, platform, campaign, quality, source };
}

/**
 * Full Spectrum 2 interactive analytics JSON payload with live cross-filtering
 * and 5-minute stale-while-revalidate KV caching for Meta Graph API data.
 *
 * GET /api/admin/links/[id]/analytics?days=7&granularity=daily&hours=24&unique=0&country=&city=&platform=&campaign=&quality=&source=&funnelGroup=source
 */
export const GET: APIRoute = async (context) => {
  const env = getRuntimeEnv(context);
  const blocked = await requireAdmin(context.request, env);
  if (blocked) return blocked;

  const linkId = context.params.id ?? "";
  const link = await getLinkById(env, linkId);
  if (!link) return notFound();

  const params = context.url.searchParams;
  const rawDays = Number(params.get("days") ?? params.get("range") ?? "7");
  const days = Number.isFinite(rawDays) && rawDays >= 1 && rawDays <= 365 ? Math.round(rawDays) : 7;
  const granularity = params.get("granularity") === "hourly" ? "hourly" : "daily";
  const rawHours = Number(params.get("hours") ?? "24");
  const hours = Number.isFinite(rawHours) && rawHours >= 1 && rawHours <= 168 ? Math.round(rawHours) : 24;
  const unique = params.get("unique") === "1" || params.get("unique") === "true";
  const filters = parseFilters(params);
  const funnelGroup = parseFunnelGroup(params.get("funnelGroup"));

  const isHourly = granularity === "hourly";
  const rangeLabel = isHourly
    ? hours === 168
      ? "Last 7 days · hourly"
      : `Last ${hours}h`
    : `Last ${days} days`;

  const clickEventName = resolveClickEventName(link);
  const metaDays = isHourly ? Math.max(1, Math.ceil(hours / 24)) : days;
  const currency = getMetaCurrency(env);

  const [
    funnel,
    conversionFunnel,
    attributionSankey,
    rawSourceFunnels,
    timeseries,
    heatmap,
    uniqueVisitors,
    platforms,
    countries,
    cities,
    devices,
    browsers,
    os,
    campaigns,
    ads,
    placements,
    referrers,
    trafficQuality,
    superfans,
    streamAttribution,
    metaDelivery,
    metaCampaigns
  ] = await Promise.all([
    getFunnelStats(env, link.id, days, filters),
    getConversionFunnel(env, link.id, days, filters),
    getAttributionSankey(env, link.id, days, filters),
    getSourceFunnelBreakdown(env, link.id, days, filters, funnelGroup),
    isHourly
      ? getHourlyTimeseries(env, link.id, hours, filters)
      : unique
        ? getUniqueTimeseries(env, link.id, days, filters)
        : getLinkTimeseries(env, link.id, days, filters),
    getHourHeatmap(env, link.id, days, filters),
    getUniqueVisitors(env, link.id, days, filters),
    getPlatformClicks(env, link.id, filters, days),
    getGeoConversionBreakdown(env, link.id, days, filters),
    getCityConversionBreakdown(env, link.id, days, filters.country, filters),
    getDeviceBreakdown(env, link.id, days, filters),
    getBrowserBreakdown(env, link.id, days, filters),
    getOsBreakdown(env, link.id, days, filters),
    getCampaignBreakdown(env, link.id, days, filters),
    getAdBreakdown(env, link.id, days, filters),
    getPlacementBreakdown(env, link.id, days, filters),
    getReferrerBreakdown(env, link.id, days, filters),
    getTrafficQualityBreakdown(env, link.id, days, filters),
    getSuperfanStats(env, link.id, days),
    getStreamAttributionSummary(env, link, days),
    (async () => {
      try {
        const [pixelId, metaAccessToken, logs, delivery, sentConversions, sentCurrentEvent] = await Promise.all([
          getMetaPixelId(env),
          getMetaAccessToken(env),
          listCapiLogsByLink(env, link.id, 20, days),
          getCapiDeliveryStats(env, link.id, days),
          countSentCapiConversions(env, link.id, days, clickEventName),
          countSentCapiByEventName(env, link.id, clickEventName, days)
        ]);
        const quality: MetaDatasetQuality | null =
          pixelId && metaAccessToken
            ? await getKvSwr(context, env, `swr:meta-quality:${pixelId}`, () => getMetaDatasetQuality(env))
            : null;
        return {
          pixelId: pixelId ?? "",
          hasAccessToken: Boolean(metaAccessToken),
          delivery,
          sentConversions,
          sentCurrentEvent,
          quality,
          logs
        };
      } catch {
        return null;
      }
    })(),
    (async () => {
      try {
        const [linkCampaignAttribution, metaAccessToken, metaAdAccountId] = await Promise.all([
          getLinkCampaignAttribution(env, link.id, metaDays, filters),
          getMetaAccessToken(env),
          getMetaAdAccountId(env)
        ]);
        const configured = Boolean(metaAdAccountId && metaAccessToken);
        const insights: MetaAdsInsights | null = configured
          ? await getKvSwr(
              context,
              env,
              `swr:meta-insights:${metaAdAccountId}:${metaDays}:${clickEventName.toLowerCase()}`,
              () => getMetaAdsInsights(env, metaDays, clickEventName)
            )
          : null;
        const campaignIds = linkCampaignAttribution.map((row) => row.campaignId).filter(Boolean);
        const nameOverrides =
          configured && campaignIds.length > 0
            ? new Map(
                Object.entries(
                  await getKvSwr(
                    context,
                    env,
                    `swr:meta-campaign-names:${campaignIds.slice().sort().join(",")}`,
                    async () => Object.fromEntries((await resolveCampaignNames(env, campaignIds)).entries())
                  )
                )
              )
            : new Map<string, string>();
        return {
          configured,
          currency: insights?.currency ?? currency,
          insights,
          performance: buildCampaignPerformance(linkCampaignAttribution, insights, nameOverrides)
        };
      } catch {
        return null;
      }
    })()
  ]);

  const enrichedConversionFunnel = {
    ...conversionFunnel,
    confirmedStreams: streamAttribution.totalStreams,
    estimatedRevenueUsd: streamAttribution.totalRevenueUsd
  };

  const performanceRows = metaCampaigns?.performance ?? [];
  const matchedMetaRows = performanceRows.filter(
    (row) => row.spend !== null || row.impressions !== null || row.metaClicks !== null || row.metaResults !== null
  );
  const metaTotals =
    matchedMetaRows.length > 0
      ? {
          spend: matchedMetaRows.reduce((sum, row) => sum + (row.spend ?? 0), 0),
          impressions: matchedMetaRows.reduce((sum, row) => sum + (row.impressions ?? 0), 0),
          metaClicks: matchedMetaRows.reduce((sum, row) => sum + (row.metaClicks ?? 0), 0),
          metaResults: matchedMetaRows.reduce((sum, row) => sum + (row.metaResults ?? 0), 0),
          currency: metaCampaigns?.currency ?? currency
        }
      : null;

  let sourceFunnels: SourceFunnelRow[] = rawSourceFunnels;
  if (funnelGroup === "campaign" && metaCampaigns) {
    const perfById = new Map<string, { displayName: string; spend: number | null; impressions: number | null; metaClicks: number | null }>();
    const perfByName = new Map<string, { displayName: string; spend: number | null; impressions: number | null; metaClicks: number | null }>();
    for (const row of metaCampaigns.insights?.campaigns ?? []) {
      const entry = {
        displayName: row.campaignName,
        spend: row.spend,
        impressions: row.impressions,
        metaClicks: row.clicks
      };
      if (row.campaignId) perfById.set(row.campaignId.trim(), entry);
      if (row.campaignName) perfByName.set(row.campaignName.trim().toLowerCase(), entry);
    }
    for (const row of performanceRows) {
      const entry = {
        displayName: row.displayName,
        spend: row.spend,
        impressions: row.impressions,
        metaClicks: row.metaClicks
      };
      if (row.campaignId) perfById.set(row.campaignId.trim(), entry);
      if (row.displayName) perfByName.set(row.displayName.trim().toLowerCase(), entry);
    }

    sourceFunnels = rawSourceFunnels.map((row) => {
      const matched = perfById.get(row.key.trim()) ?? perfByName.get(row.label.trim().toLowerCase());
      if (!matched || (matched.spend === null && matched.impressions === null && matched.metaClicks === null)) {
        return row;
      }
      const spend = matched.spend;
      return {
        ...row,
        label: row.label === row.key && matched.displayName ? matched.displayName : row.label,
        spend,
        impressions: matched.impressions,
        metaClicks: matched.metaClicks,
        costPerTap: spend !== null && row.qualifiedTaps > 0 ? spend / row.qualifiedTaps : null,
        costPerHandoff: spend !== null && row.appHandoffs > 0 ? spend / row.appHandoffs : null
      };
    });
  }

  return json(
    {
      linkId: link.id,
      rangeLabel,
      funnel,
      conversionFunnel: enrichedConversionFunnel,
      attributionSankey,
      sourceFunnels,
      funnelGroup,
      metaTotals,
      timeseries,
      heatmap,
      uniqueVisitors,
      platforms,
      countries,
      cities,
      devices,
      browsers,
      os,
      campaigns,
      ads,
      placements,
      referrers,
      trafficQuality,
      superfans,
      streamAttribution,
      metaDelivery,
      metaCampaigns
    },
    { headers: { "cache-control": "private, no-store" } }
  );
};

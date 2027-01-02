// 100% REAL Tapered Geometric Conversion Funnel, 4-Column Interactive Attribution Sankey,
// and Source-vs-Source Attribution Funnel Matrix (zero external charting dependencies).

import { countryFlag, getCountryName } from "./iso-country-map";

export interface ConversionFunnelData {
  landingHits: number;
  verifiedViews: number;
  audioPlays: number;
  qualifiedTaps: number;
  appHandoffs: number;
  presaves: number;
  avgDwellMs: number;
  avgAudioMs: number;
  avgIntentScore: number;
  repeatFanRate?: number;
  botFilteredHits?: number;
  bouncedTaps?: number;
  webFallbackTaps?: number;
  oauthPresaves?: number;
  confirmedStreams?: number;
  estimatedRevenueUsd?: number;
}

export interface MetaTotalsData {
  spend: number;
  impressions: number;
  metaClicks: number;
  metaResults: number;
  currency: string;
}

export interface SankeyNode {
  id: string;
  column: 0 | 1 | 2 | 3;
  label: string;
  value: number;
  filterKey?: "source" | "campaign" | "country" | "platform";
  filterValue?: string;
}

export interface SankeyLink {
  source: string;
  target: string;
  value: number;
}

export interface AttributionSankeyData {
  nodes: SankeyNode[];
  links: SankeyLink[];
  totalEvents: number;
}

export interface SourceFunnelRow {
  key: string;
  label: string;
  groupBy: string;
  landingHits: number;
  verifiedViews: number;
  viewRate: number;
  audioPlays: number;
  audioRate: number;
  qualifiedTaps: number;
  tapCtr: number;
  appHandoffs: number;
  handoffRate: number;
  presaves: number;
  avgIntentScore: number;
  avgDwellMs: number;
  cleanShare: number;
  spend?: number | null;
  impressions?: number | null;
  metaClicks?: number | null;
  costPerTap?: number | null;
  costPerHandoff?: number | null;
}

export type FunnelDisplayMode = "volume" | "retention" | "cost";
export type FunnelGroupBy = "source" | "campaign" | "ad" | "placement" | "country";

interface FunnelStage {
  key: string;
  label: string;
  shortLabel: string;
  value: number;
  color: string;
  colorSoft: string;
  costUnit: string;
  badge?: string;
  extraNotes: string[];
}

function esc(v: unknown): string {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtNum(n: number): string {
  if (!Number.isFinite(n)) return "0";
  return Math.round(n).toLocaleString("en-US");
}

function fmtCompact(n: number): string {
  if (!Number.isFinite(n)) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}k`;
  return Math.round(n).toLocaleString("en-US");
}

function fmtMoney(amount: number, currency = "USD"): string {
  if (!Number.isFinite(amount)) return "—";
  const digits = amount > 0 && amount < 0.1 ? 3 : 2;
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: currency || "USD",
      minimumFractionDigits: digits,
      maximumFractionDigits: digits
    }).format(amount);
  } catch {
    return `$${amount.toFixed(digits)}`;
  }
}

function fmtDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0s";
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const m = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${m}m ${rem}s`;
}

function fmtPct(ratio: number): string {
  if (!Number.isFinite(ratio) || ratio <= 0) return "0.0%";
  const pct = Math.min(100, ratio * 100);
  return pct >= 10 ? `${pct.toFixed(1)}%` : `${pct.toFixed(1)}%`;
}

// ── 1. REAL GEOMETRIC TAPERED CONVERSION FUNNEL ──────────────────────────────

export class S2TaperedFunnelController {
  private root: HTMLElement;
  private stageEl: HTMLElement;
  private tooltipEl: HTMLElement;
  private botBadgeEl: HTMLElement | null;
  private costHintEl: HTMLElement | null;
  private mode: FunnelDisplayMode = "volume";
  private lastFunnel: ConversionFunnelData | null = null;
  private lastMeta: MetaTotalsData | null = null;

  constructor(root: HTMLElement) {
    this.root = root;
    this.stageEl = root.querySelector("#s2TaperedFunnelCanvas")!;
    this.tooltipEl = root.querySelector("#s2FunnelTooltip")!;
    this.botBadgeEl = root.querySelector("#s2FunnelBotBadge");
    this.costHintEl = root.querySelector("#s2FunnelCostHint");
    this.bindModeToggle();
  }

  private bindModeToggle() {
    this.root.addEventListener("click", (ev) => {
      const btn = (ev.target as Element).closest<HTMLButtonElement>("[data-funnel-mode]");
      if (!btn) return;
      const next = (btn.dataset.funnelMode as FunnelDisplayMode) || "volume";
      this.mode = next;
      for (const s of this.root.querySelectorAll<HTMLButtonElement>("[data-funnel-mode]")) {
        const active = s === btn;
        s.classList.toggle("is-active", active);
        s.setAttribute("aria-pressed", String(active));
      }
      if (this.lastFunnel) this.render(this.lastFunnel, this.lastMeta);
    });
  }

  private buildStages(funnel: ConversionFunnelData, meta: MetaTotalsData | null): FunnelStage[] {
    const stages: FunnelStage[] = [];
    const hasMetaImps = Boolean(meta && meta.impressions > 0);

    if (hasMetaImps && meta) {
      stages.push({
        key: "meta_impressions",
        label: "Meta Ad Impressions",
        shortLabel: "Impressions",
        value: meta.impressions,
        color: "#6b7cff",
        colorSoft: "rgba(107, 124, 255, 0.24)",
        costUnit: "imp",
        extraNotes: meta.spend > 0 ? [`CPM: ${fmtMoney((meta.spend / meta.impressions) * 1000, meta.currency)}`] : []
      });
      stages.push({
        key: "meta_clicks",
        label: "Meta Ad Clicks",
        shortLabel: "Ad Clicks",
        value: meta.metaClicks,
        color: "#5c7cfa",
        colorSoft: "rgba(92, 124, 250, 0.24)",
        costUnit: "click",
        extraNotes: meta.metaResults > 0 ? [`Meta reported results: ${fmtNum(meta.metaResults)}`] : []
      });
    }

    const botFiltered = Number(funnel.botFilteredHits ?? 0);
    stages.push({
      key: "landing",
      label: "Landing Hits",
      shortLabel: "Landing",
      value: Math.max(funnel.landingHits ?? 0, funnel.verifiedViews ?? 0),
      color: "#4b75ff",
      colorSoft: "rgba(75, 117, 255, 0.24)",
      costUnit: "hit",
      badge: botFiltered > 0 ? `${fmtCompact(botFiltered)} bots filtered` : undefined,
      extraNotes: botFiltered > 0 ? [`Bot / crawler hits filtered: ${fmtNum(botFiltered)}`] : []
    });

    stages.push({
      key: "views",
      label: "JS-Verified Views",
      shortLabel: "Verified Views",
      value: funnel.verifiedViews ?? 0,
      color: "#3b63fb",
      colorSoft: "rgba(59, 99, 251, 0.26)",
      costUnit: "view",
      extraNotes: funnel.avgDwellMs > 0 ? [`Avg page dwell: ${fmtDuration(funnel.avgDwellMs)}`] : []
    });

    stages.push({
      key: "audio",
      label: "Audio Previews",
      shortLabel: "Audio Plays",
      value: funnel.audioPlays ?? 0,
      color: "#cc5de8",
      colorSoft: "rgba(204, 93, 232, 0.24)",
      costUnit: "play",
      extraNotes: funnel.avgAudioMs > 0 ? [`Avg audio listen: ${fmtDuration(funnel.avgAudioMs)}`] : []
    });

    stages.push({
      key: "taps",
      label: "Qualified DSP Taps",
      shortLabel: "DSP Taps",
      value: funnel.qualifiedTaps ?? 0,
      color: "#33ab84",
      colorSoft: "rgba(51, 171, 132, 0.26)",
      costUnit: "tap",
      extraNotes:
        (funnel.bouncedTaps ?? 0) > 0 || (funnel.webFallbackTaps ?? 0) > 0
          ? [
              `Web fallback taps: ${fmtNum(funnel.webFallbackTaps ?? 0)}`,
              `Bounced taps: ${fmtNum(funnel.bouncedTaps ?? 0)}`
            ]
          : []
    });

    stages.push({
      key: "handoffs",
      label: "Confirmed App Handoffs",
      shortLabel: "App Handoffs",
      value: funnel.appHandoffs ?? 0,
      color: "#22b8cf",
      colorSoft: "rgba(34, 184, 207, 0.26)",
      costUnit: "handoff",
      extraNotes: []
    });

    const oauthPresaves = Number(funnel.oauthPresaves ?? 0);
    const totalPresaves = Number(funnel.presaves ?? 0);
    const confirmedStreams = Number(funnel.confirmedStreams ?? 0);
    const estRevenue = Number(funnel.estimatedRevenueUsd ?? 0);
    const finalNotes: string[] = [];
    if (oauthPresaves > 0) finalNotes.push(`OAuth Spotify pre-saves: ${fmtNum(oauthPresaves)}`);
    if (totalPresaves > oauthPresaves) finalNotes.push(`Email / pre-save signups: ${fmtNum(totalPresaves)}`);
    if (confirmedStreams > 0) finalNotes.push(`Confirmed DSP streams: ${fmtNum(confirmedStreams)}`);
    if (estRevenue > 0) finalNotes.push(`Estimated royalties: ${fmtMoney(estRevenue, "USD")}`);

    const finalLabel =
      confirmedStreams > 0 && totalPresaves > 0
        ? "Pre-Saves & Streams"
        : confirmedStreams > 0
          ? "Confirmed Streams"
          : "Pre-Saves & Signups";
    const finalValue = confirmedStreams > 0 && totalPresaves === 0 ? confirmedStreams : totalPresaves + confirmedStreams;

    stages.push({
      key: "outcome",
      label: finalLabel,
      shortLabel: confirmedStreams > 0 ? "Streams" : "Pre-Saves",
      value: finalValue,
      color: "#ff922b",
      colorSoft: "rgba(255, 146, 43, 0.26)",
      costUnit: confirmedStreams > 0 && totalPresaves === 0 ? "stream" : "save",
      extraNotes: finalNotes
    });

    return stages;
  }

  public render(funnel: ConversionFunnelData, meta: MetaTotalsData | null) {
    this.lastFunnel = funnel;
    this.lastMeta = meta;

    const stages = this.buildStages(funnel, meta);
    const spend = meta && meta.spend > 0 ? meta.spend : 0;
    const currency = meta?.currency || "USD";

    if (this.botBadgeEl) {
      const bots = Number(funnel.botFilteredHits ?? 0);
      this.botBadgeEl.hidden = bots <= 0;
      if (bots > 0) this.botBadgeEl.textContent = `${fmtNum(bots)} bots filtered`;
    }

    if (this.costHintEl) {
      this.costHintEl.hidden = !(this.mode === "cost" && spend <= 0);
    }

    const topValue = Math.max(1, ...stages.map((s) => s.value));
    const hasAnyData = stages.some((s) => s.value > 0);
    const hasHugeSpan = topValue / Math.max(1, stages[stages.length - 1]?.value || 1) > 25;

    // SVG layout dimensions
    const W = 680;
    const labelColW = 164;
    const funnelLeft = labelColW + 10;
    const funnelMaxW = 310;
    const funnelCenterX = funnelLeft + funnelMaxW / 2;
    const rightColX = funnelLeft + funnelMaxW + 16;

    const barH = 34;
    const bridgeH = 18;
    const padTop = 10;
    const padBottom = 10;
    const totalH = padTop + stages.length * barH + (stages.length - 1) * bridgeH + padBottom;

    // Compute visual widths (monotonically meaningful with visual floor so downstream stages stay legible)
    const widths = stages.map((st, idx) => {
      if (!hasAnyData) return funnelMaxW * (1 - idx * 0.09);
      if (st.value <= 0) return Math.max(18, funnelMaxW * 0.07);
      const ratio = Math.max(0, Math.min(1, st.value / topValue));
      const scaled =
        this.mode === "retention"
          ? Math.max(0.08, ratio)
          : hasHugeSpan
            ? Math.max(0.14, Math.pow(ratio, 0.42))
            : Math.max(0.14, Math.pow(ratio, 0.65));
      return funnelMaxW * scaled;
    });

    const defs: string[] = [];
    const bridgesMarkup: string[] = [];
    const barsMarkup: string[] = [];

    stages.forEach((st, idx) => {
      const y = padTop + idx * (barH + bridgeH);
      const w = widths[idx];
      const x0 = funnelCenterX - w / 2;
      const x1 = funnelCenterX + w / 2;
      const gradId = `s2FunnelGrad-${idx}`;

      defs.push(`<linearGradient id="${gradId}" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="${st.color}" stop-opacity="0.86" />
        <stop offset="50%" stop-color="${st.color}" stop-opacity="1" />
        <stop offset="100%" stop-color="${st.color}" stop-opacity="0.86" />
      </linearGradient>`);

      // Smooth cubic Bezier tapered trapezoid bridge to next stage
      if (idx < stages.length - 1) {
        const nextW = widths[idx + 1];
        const nx0 = funnelCenterX - nextW / 2;
        const nx1 = funnelCenterX + nextW / 2;
        const yBot = y + barH;
        const yNext = yBot + bridgeH;
        const midY = yBot + bridgeH * 0.52;
        const nextStage = stages[idx + 1];
        const bridgeGradId = `s2FunnelBridge-${idx}`;

        defs.push(`<linearGradient id="${bridgeGradId}" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stop-color="${st.color}" stop-opacity="0.34" />
          <stop offset="100%" stop-color="${nextStage.color}" stop-opacity="0.24" />
        </linearGradient>`);

        const bridgeD = [
          `M ${x0.toFixed(1)},${yBot.toFixed(1)}`,
          `C ${x0.toFixed(1)},${midY.toFixed(1)} ${nx0.toFixed(1)},${midY.toFixed(1)} ${nx0.toFixed(1)},${yNext.toFixed(1)}`,
          `L ${nx1.toFixed(1)},${yNext.toFixed(1)}`,
          `C ${nx1.toFixed(1)},${midY.toFixed(1)} ${x1.toFixed(1)},${midY.toFixed(1)} ${x1.toFixed(1)},${yBot.toFixed(1)}`,
          "Z"
        ].join(" ");

        const stepConv = st.value > 0 ? nextStage.value / st.value : 0;
        const dropCount = Math.max(0, st.value - nextStage.value);
        const stepPillText = st.value > 0 ? fmtPct(stepConv) : "—";
        const dropText = st.value > 0 && dropCount > 0 ? `-${fmtCompact(dropCount)}` : "";

        bridgesMarkup.push(`<g class="s2-funnel-bridge">
          <path d="${bridgeD}" fill="url(#${bridgeGradId})" />
          ${
            st.value > 0
              ? `<g transform="translate(${funnelCenterX.toFixed(1)}, ${(yBot + bridgeH / 2).toFixed(1)})">
                  <rect x="-26" y="-8.5" width="52" height="17" rx="8.5" class="s2-step-conv-pill" />
                  <text class="s2-step-conv-text" x="0" y="3.5" text-anchor="middle">${esc(stepPillText)}</text>
                </g>`
              : ""
          }
          ${
            dropText
              ? `<text class="s2-drop-text" x="${rightColX}" y="${(yBot + bridgeH / 2 + 3.5).toFixed(1)}">${esc(dropText)} drop</text>`
              : ""
          }
        </g>`);
      }

      // Stage metrics
      const prevStage = idx > 0 ? stages[idx - 1] : null;
      const pctOfTop = hasAnyData ? st.value / topValue : 0;
      const costPerUnit = spend > 0 && st.value > 0 ? spend / st.value : null;

      let centerReadout = fmtCompact(st.value);
      if (this.mode === "retention") {
        centerReadout = idx === 0 && hasAnyData ? "100%" : hasAnyData ? fmtPct(pctOfTop) : "—";
      } else if (this.mode === "cost") {
        if (costPerUnit !== null) {
          centerReadout =
            st.key === "meta_impressions"
              ? `${fmtMoney(costPerUnit * 1000, currency)} CPM`
              : `${fmtMoney(costPerUnit, currency)}/${st.costUnit}`;
        } else {
          centerReadout = fmtCompact(st.value);
        }
      }

      // Right-hand secondary readout (volume + cost or % of top)
      let rightMain = fmtNum(st.value);
      let rightSub = idx === 0 ? "100% of funnel" : prevStage && prevStage.value > 0 ? `${fmtPct(pctOfTop)} of top` : "—";
      if (costPerUnit !== null && this.mode !== "cost") {
        rightSub =
          st.key === "meta_impressions"
            ? `${fmtMoney(costPerUnit * 1000, currency)} CPM`
            : `${fmtMoney(costPerUnit, currency)}/${st.costUnit}`;
      } else if (this.mode === "cost" && costPerUnit !== null) {
        rightMain =
          st.key === "meta_impressions"
            ? `${fmtMoney(costPerUnit * 1000, currency)}`
            : `${fmtMoney(costPerUnit, currency)}`;
        rightSub = `${fmtCompact(st.value)} ${st.costUnit}s`;
      }

      const barR = 6;
      barsMarkup.push(`<g class="s2-funnel-stage-g" data-stage-idx="${idx}" tabindex="0" role="button" aria-label="${esc(st.label)}: ${esc(fmtNum(st.value))}">
        <text class="s2-stage-index-txt" x="6" y="${(y + barH / 2 + 4).toFixed(1)}">${idx + 1}</text>
        <text class="s2-stage-label-txt" x="24" y="${(y + (st.badge ? 14 : barH / 2 + 4)).toFixed(1)}">${esc(st.label)}</text>
        ${st.badge ? `<text class="s2-stage-badge-txt" x="24" y="${(y + 27).toFixed(1)}">${esc(st.badge)}</text>` : ""}
        <rect class="s2-stage-bar" x="${x0.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${barH}" rx="${barR}" fill="url(#${gradId})" />
        <text class="s2-stage-bar-val" x="${funnelCenterX.toFixed(1)}" y="${(y + barH / 2 + 4.5).toFixed(1)}" text-anchor="middle">${esc(centerReadout)}</text>
        <text class="s2-stage-right-val" x="${rightColX}" y="${(y + 15).toFixed(1)}">${esc(rightMain)}</text>
        <text class="s2-stage-right-sub" x="${rightColX}" y="${(y + 28).toFixed(1)}">${esc(rightSub)}</text>
      </g>`);
    });

    this.stageEl.innerHTML = `<svg class="s2-tapered-svg" viewBox="0 0 ${W} ${totalH}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Tapered conversion funnel">
      <defs>${defs.join("")}</defs>
      <g class="s2-funnel-bridges">${bridgesMarkup.join("")}</g>
      <g class="s2-funnel-bars">${barsMarkup.join("")}</g>
    </svg>`;

    // Bind hover tooltips on every stage trapezoid
    const stageNodes = this.stageEl.querySelectorAll<SVGGElement>(".s2-funnel-stage-g");
    stageNodes.forEach((node) => {
      const idx = Number(node.dataset.stageIdx);
      const st = stages[idx];
      if (!st) return;

      const showTip = (ev: MouseEvent | FocusEvent) => {
        const prev = idx > 0 ? stages[idx - 1] : null;
        const pctTop = hasAnyData ? fmtPct(st.value / topValue) : "—";
        const stepPct = prev && prev.value > 0 ? fmtPct(st.value / prev.value) : idx === 0 ? "100%" : "—";
        const dropped = prev ? Math.max(0, prev.value - st.value) : 0;
        const cpa = spend > 0 && st.value > 0 ? spend / st.value : null;

        this.tooltipEl.innerHTML = `
          <div class="s2-tip-title" style="display:flex;align-items:center;gap:0.4rem">
            <span style="width:9px;height:9px;border-radius:50%;background:${st.color};display:inline-block"></span>
            ${esc(st.label)}
          </div>
          <dl class="chart-tooltip-stats">
            <dt>Volume</dt><dd>${fmtNum(st.value)}</dd>
            <dt>% of top</dt><dd>${pctTop}</dd>
            <dt>Step conversion</dt><dd>${stepPct}</dd>
            ${prev ? `<dt>Dropped from prev</dt><dd>-${fmtNum(dropped)}</dd>` : ""}
            ${
              cpa !== null
                ? `<dt>Cost / ${esc(st.costUnit)}</dt><dd style="color:var(--s2-positive)">${
                    st.key === "meta_impressions"
                      ? `${fmtMoney(cpa * 1000, currency)} CPM`
                      : fmtMoney(cpa, currency)
                  }</dd>`
                : ""
            }
          </dl>
          ${
            st.extraNotes.length > 0
              ? `<div class="s2-tip-notes">${st.extraNotes.map((n) => `<div>${esc(n)}</div>`).join("")}</div>`
              : ""
          }`;
        this.tooltipEl.hidden = false;

        const wrapRect = this.stageEl.getBoundingClientRect();
        let left = 220;
        let top = 16;
        if (ev instanceof MouseEvent) {
          left = ev.clientX - wrapRect.left + 14;
          top = ev.clientY - wrapRect.top - 14;
        }
        const maxLeft = Math.max(8, wrapRect.width - this.tooltipEl.offsetWidth - 8);
        const maxTop = Math.max(8, wrapRect.height - this.tooltipEl.offsetHeight - 8);
        if (left > maxLeft && ev instanceof MouseEvent) {
          left = Math.max(8, ev.clientX - wrapRect.left - this.tooltipEl.offsetWidth - 14);
        }
        this.tooltipEl.style.left = `${Math.max(8, Math.min(maxLeft, left))}px`;
        this.tooltipEl.style.top = `${Math.max(8, Math.min(maxTop, top))}px`;
      };

      node.addEventListener("mouseenter", showTip);
      node.addEventListener("mousemove", showTip);
      node.addEventListener("focus", showTip);
      node.addEventListener("mouseleave", () => {
        this.tooltipEl.hidden = true;
      });
      node.addEventListener("blur", () => {
        this.tooltipEl.hidden = true;
      });
    });
  }
}

// ── 2. 4-COLUMN INTERACTIVE ATTRIBUTION SANKEY + SOURCE FUNNEL MATRIX ────────

export interface AttributionFlowCallbacks {
  onCrossFilter: (filterKey: "source" | "campaign" | "country" | "platform", filterValue: string) => void;
  onFunnelGroupChange: (group: FunnelGroupBy) => void;
}

const COLUMN_HEADERS = ["Channel / Source", "Campaign / Market", "DSP Destination", "Verified Outcome"];

const DSP_PALETTE: Record<string, string> = {
  spotify: "#1db954",
  apple: "#fa243c",
  youtube: "#ff0033",
  soundcloud: "#ff5500",
  bandcamp: "#1da0c3",
  deezer: "#a238ff",
  tidal: "#00c8d7",
  amazon: "#00a8e1",
  presave: "#fcc419"
};

const SOURCE_PALETTE: Record<string, string> = {
  meta: "#3b63fb",
  facebook: "#3b63fb",
  instagram: "#cc5de8",
  tiktok: "#e64980",
  youtube: "#ff5500",
  google: "#22b8cf",
  spotify: "#1db954",
  direct: "#5c7cfa",
  organic: "#33ab84"
};

const OUTCOME_PALETTE: Record<string, string> = {
  handoff: "#33ab84",
  presave: "#fcc419",
  stream: "#1db954",
  tap: "#22b8cf",
  audio: "#cc5de8",
  view: "#5c7cfa",
  fallback: "#ff922b",
  bounce: "#e34850"
};

const COL_FALLBACKS = [
  ["#3b63fb", "#e64980", "#cc5de8", "#22b8cf", "#ff922b", "#5c7cfa"],
  ["#5c7cfa", "#4b75ff", "#22b8cf", "#33ab84", "#9775fa", "#ff922b"],
  ["#1db954", "#fa243c", "#ff5500", "#22b8cf", "#a238ff", "#5c7cfa"],
  ["#33ab84", "#22b8cf", "#fcc419", "#cc5de8", "#ff922b", "#e34850"]
];

function sankeyNodeColor(node: SankeyNode, indexInCol: number): string {
  const low = `${node.id} ${node.label}`.toLowerCase();
  if (node.column === 0) {
    for (const [k, c] of Object.entries(SOURCE_PALETTE)) {
      if (low.includes(k)) return c;
    }
  } else if (node.column === 2) {
    for (const [k, c] of Object.entries(DSP_PALETTE)) {
      if (low.includes(k)) return c;
    }
  } else if (node.column === 3) {
    for (const [k, c] of Object.entries(OUTCOME_PALETTE)) {
      if (low.includes(k)) return c;
    }
  }
  const list = COL_FALLBACKS[node.column] ?? COL_FALLBACKS[0];
  return list[indexInCol % list.length];
}

function truncateLabel(text: string, maxChars = 22): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars - 1)}…`;
}

export class S2AttributionFlowController {
  private root: HTMLElement;
  private sankeyWrap: HTMLElement;
  private sankeyCanvas: HTMLElement;
  private sankeyTooltip: HTMLElement;
  private sankeyBadge: HTMLElement | null;
  private matrixBody: HTMLElement;
  private matrixColHead: HTMLElement | null;
  private callbacks: AttributionFlowCallbacks;

  private activeGroup: FunnelGroupBy = "source";
  private activeFilters: Partial<Record<"source" | "campaign" | "country" | "platform", string>> = {};
  private currency = "USD";

  constructor(root: HTMLElement, callbacks: AttributionFlowCallbacks) {
    this.root = root;
    this.sankeyWrap = root.querySelector("#s2SankeyWrap")!;
    this.sankeyCanvas = root.querySelector("#s2SankeyCanvas")!;
    this.sankeyTooltip = root.querySelector("#s2SankeyTooltip")!;
    this.sankeyBadge = root.querySelector("#s2SankeyTotalBadge");
    this.matrixBody = root.querySelector("#s2SourceMatrixBody")!;
    this.matrixColHead = root.querySelector("#s2MatrixGroupCol");
    this.callbacks = callbacks;
    this.bindEvents();
  }

  private bindEvents() {
    this.root.addEventListener("click", (ev) => {
      const target = ev.target as Element;

      const groupBtn = target.closest<HTMLButtonElement>("[data-funnel-group]");
      if (groupBtn) {
        const next = (groupBtn.dataset.funnelGroup as FunnelGroupBy) || "source";
        if (next === this.activeGroup) return;
        this.activeGroup = next;
        for (const s of this.root.querySelectorAll<HTMLButtonElement>("[data-funnel-group]")) {
          const active = s === groupBtn;
          s.classList.toggle("is-active", active);
          s.setAttribute("aria-pressed", String(active));
        }
        this.callbacks.onFunnelGroupChange(next);
        return;
      }

      const matrixRow = target.closest<HTMLElement>("[data-matrix-filter-key]");
      if (matrixRow) {
        const key = matrixRow.dataset.matrixFilterKey as "source" | "campaign" | "country" | "platform";
        const val = matrixRow.dataset.matrixFilterVal ?? "";
        if (key && val) {
          this.callbacks.onCrossFilter(key, val);
        }
      }
    });
  }

  public getGroupBy(): FunnelGroupBy {
    return this.activeGroup;
  }

  public setActiveFilters(
    filters: Partial<Record<"source" | "campaign" | "country" | "platform", string>>,
    currency = "USD"
  ) {
    this.activeFilters = filters;
    this.currency = currency;
  }

  public renderSankey(data: AttributionSankeyData | null) {
    if (!data || data.totalEvents <= 0 || !data.nodes || data.nodes.length === 0) {
      if (this.sankeyBadge) this.sankeyBadge.textContent = "Awaiting events";
      this.sankeyCanvas.innerHTML = `<div class="s2-sankey-empty">
        <div class="s2-sankey-empty-cols">
          <div class="s2-sankey-empty-col"><strong>1. Channel / Source</strong><span>Meta Ads, TikTok, Instagram, Direct, Organic</span></div>
          <div class="s2-sankey-empty-arrow" aria-hidden="true">→</div>
          <div class="s2-sankey-empty-col"><strong>2. Campaign / Market</strong><span>UTM campaigns or top listener countries</span></div>
          <div class="s2-sankey-empty-arrow" aria-hidden="true">→</div>
          <div class="s2-sankey-empty-col"><strong>3. DSP Destination</strong><span>Spotify, Apple Music, YouTube, SoundCloud</span></div>
          <div class="s2-sankey-empty-arrow" aria-hidden="true">→</div>
          <div class="s2-sankey-empty-col"><strong>4. Verified Outcome</strong><span>App Handoffs, Pre-Saves, Qualified Taps</span></div>
        </div>
        <p class="muted" style="margin:0.65rem 0 0;font-size:0.8rem">Real attribution ribbons will populate automatically as listeners land and tap through your smartlink.</p>
      </div>`;
      return;
    }

    if (this.sankeyBadge) {
      this.sankeyBadge.textContent = `${fmtNum(data.totalEvents)} attributed events`;
    }

    const W = 940;
    const headerH = 28;
    const padBottom = 16;
    const nodeW = 14;
    const colXs = [16, 314, 612, 910];

    // Group nodes by column (0..3)
    const cols: SankeyNode[][] = [[], [], [], []];
    const nodeById = new Map<string, SankeyNode>();
    for (const n of data.nodes) {
      const c = Math.max(0, Math.min(3, n.column)) as 0 | 1 | 2 | 3;
      cols[c].push(n);
      nodeById.set(n.id, n);
    }

    // Valid links with positive values
    const validLinks = (data.links ?? []).filter(
      (l) => l.value > 0 && nodeById.has(l.source) && nodeById.has(l.target)
    );

    // Compute exact effective weight of each node (max of declared value, incoming sum, outgoing sum)
    const inSum = new Map<string, number>();
    const outSum = new Map<string, number>();
    for (const l of validLinks) {
      outSum.set(l.source, (outSum.get(l.source) ?? 0) + l.value);
      inSum.set(l.target, (inSum.get(l.target) ?? 0) + l.value);
    }
    const nodeWeight = new Map<string, number>();
    for (const n of data.nodes) {
      nodeWeight.set(n.id, Math.max(1, n.value, inSum.get(n.id) ?? 0, outSum.get(n.id) ?? 0));
    }

    // Sort each column descending by weight
    for (const col of cols) {
      col.sort((a, b) => (nodeWeight.get(b.id) ?? 0) - (nodeWeight.get(a.id) ?? 0));
    }

    const maxNodesInCol = Math.max(1, ...cols.map((c) => c.length));
    const H = Math.max(330, Math.min(470, headerH + padBottom + maxNodesInCol * 42 + 24));
    const plotH = H - headerH - padBottom;
    const nodeGap = maxNodesInCol > 8 ? 7 : 11;

    // Determine global vertical scale so columns stay proportional across the flow
    const colTotals = cols.map((col) => col.reduce((s, n) => s + (nodeWeight.get(n.id) ?? 0), 0));
    const maxColTotal = Math.max(1, ...colTotals);
    const maxGaps = Math.max(0, maxNodesInCol - 1) * nodeGap;
    const pxPerUnit = Math.max(0.05, (plotH - maxGaps) / maxColTotal);

    interface LayoutNode {
      node: SankeyNode;
      x: number;
      y: number;
      h: number;
      color: string;
      weight: number;
      outOffset: number;
      inOffset: number;
    }

    const layoutNodes = new Map<string, LayoutNode>();

    cols.forEach((col, colIdx) => {
      if (col.length === 0) return;
      const rawHeights = col.map((n) => Math.max(8, (nodeWeight.get(n.id) ?? 0) * pxPerUnit));
      const sumH = rawHeights.reduce((a, b) => a + b, 0) + Math.max(0, col.length - 1) * nodeGap;
      const scaleFix = sumH > plotH ? (plotH - Math.max(0, col.length - 1) * nodeGap) / Math.max(1, rawHeights.reduce((a, b) => a + b, 0)) : 1;
      const finalHeights = rawHeights.map((h) => Math.max(6, h * scaleFix));
      const finalTotalH = finalHeights.reduce((a, b) => a + b, 0) + Math.max(0, col.length - 1) * nodeGap;
      let cursorY = headerH + Math.max(0, (plotH - finalTotalH) / 2);

      col.forEach((n, idxInCol) => {
        const h = finalHeights[idxInCol];
        layoutNodes.set(n.id, {
          node: n,
          x: colXs[colIdx],
          y: cursorY,
          h,
          color: sankeyNodeColor(n, idxInCol),
          weight: nodeWeight.get(n.id) ?? 1,
          outOffset: 0,
          inOffset: 0
        });
        cursorY += h + nodeGap;
      });
    });

    // Sort links by source y then target y to minimize ribbon crossings
    const sortedLinks = [...validLinks].sort((a, b) => {
      const sa = layoutNodes.get(a.source);
      const sb = layoutNodes.get(b.source);
      if (sa && sb && sa.y !== sb.y) return sa.y - sb.y;
      const ta = layoutNodes.get(a.target);
      const tb = layoutNodes.get(b.target);
      return (ta?.y ?? 0) - (tb?.y ?? 0);
    });

    const defs: string[] = [];
    const ribbonsMarkup: string[] = [];

    // Adjacency maps for upstream + downstream BFS path highlighting
    const outgoingLinks = new Map<string, number[]>();
    const incomingLinks = new Map<string, number[]>();

    sortedLinks.forEach((link, idx) => {
      const src = layoutNodes.get(link.source);
      const tgt = layoutNodes.get(link.target);
      if (!src || !tgt) return;

      const srcOutTotal = Math.max(1, outSum.get(link.source) ?? src.weight);
      const tgtInTotal = Math.max(1, inSum.get(link.target) ?? tgt.weight);

      const srcRibbonH = Math.max(2, (link.value / srcOutTotal) * src.h);
      const tgtRibbonH = Math.max(2, (link.value / tgtInTotal) * tgt.h);

      const sy0 = src.y + Math.min(src.h - srcRibbonH, src.outOffset);
      const sy1 = sy0 + srcRibbonH;
      src.outOffset += srcRibbonH;

      const ty0 = tgt.y + Math.min(tgt.h - tgtRibbonH, tgt.inOffset);
      const ty1 = ty0 + tgtRibbonH;
      tgt.inOffset += tgtRibbonH;

      const sx = src.x + nodeW;
      const tx = tgt.x;
      const mx = (sx + tx) / 2;

      const gradId = `s2SankeyGrad-${idx}`;
      defs.push(`<linearGradient id="${gradId}" gradientUnits="userSpaceOnUse" x1="${sx}" y1="0" x2="${tx}" y2="0">
        <stop offset="0%" stop-color="${src.color}" />
        <stop offset="100%" stop-color="${tgt.color}" />
      </linearGradient>`);

      const d = [
        `M ${sx.toFixed(1)},${sy0.toFixed(1)}`,
        `C ${mx.toFixed(1)},${sy0.toFixed(1)} ${mx.toFixed(1)},${ty0.toFixed(1)} ${tx.toFixed(1)},${ty0.toFixed(1)}`,
        `L ${tx.toFixed(1)},${ty1.toFixed(1)}`,
        `C ${mx.toFixed(1)},${ty1.toFixed(1)} ${mx.toFixed(1)},${sy1.toFixed(1)} ${sx.toFixed(1)},${sy1.toFixed(1)}`,
        "Z"
      ].join(" ");

      ribbonsMarkup.push(
        `<path class="s2-sankey-link" data-link-idx="${idx}" data-source="${esc(link.source)}" data-target="${esc(link.target)}" d="${d}" fill="url(#${gradId})" />`
      );

      const outList = outgoingLinks.get(link.source) ?? [];
      outList.push(idx);
      outgoingLinks.set(link.source, outList);

      const inList = incomingLinks.get(link.target) ?? [];
      inList.push(idx);
      incomingLinks.set(link.target, inList);
    });

    // Render column headers
    const headersMarkup = COLUMN_HEADERS.map((title, idx) => {
      const anchor = idx === 3 ? "end" : "start";
      const x = idx === 3 ? colXs[idx] + nodeW : colXs[idx];
      return `<text class="s2-sankey-col-head" x="${x}" y="15" text-anchor="${anchor}">${esc(title)}</text>`;
    }).join("");

    // Render nodes
    const nodesMarkup: string[] = [];
    for (const ln of layoutNodes.values()) {
      const n = ln.node;
      const isRightCol = n.column === 3;
      const labelX = isRightCol ? ln.x - 8 : ln.x + nodeW + 8;
      const anchor = isRightCol ? "end" : "start";
      const midY = ln.y + ln.h / 2;
      const filterable = Boolean(n.filterKey && n.filterValue);
      const isActiveFilter = Boolean(
        n.filterKey && n.filterValue && this.activeFilters[n.filterKey] === n.filterValue
      );

      const displayLabel =
        n.filterKey === "country" && n.filterValue && n.filterValue.length === 2
          ? `${countryFlag(n.filterValue)} ${truncateLabel(n.label, 18)}`
          : truncateLabel(n.label, 22);

      nodesMarkup.push(`<g class="s2-sankey-node ${filterable ? "is-filterable" : ""} ${isActiveFilter ? "is-active-filter" : ""}" data-node-id="${esc(n.id)}" ${filterable ? `tabindex="0" role="button"` : ""} aria-label="${esc(n.label)}: ${esc(fmtNum(n.value))}">
        <rect x="${ln.x}" y="${ln.y.toFixed(1)}" width="${nodeW}" height="${ln.h.toFixed(1)}" rx="3.5" fill="${ln.color}" />
        <text class="s2-sankey-node-label" x="${labelX}" y="${(midY - 1).toFixed(1)}" text-anchor="${anchor}">${esc(displayLabel)}</text>
        <text class="s2-sankey-node-val" x="${labelX}" y="${(midY + 11).toFixed(1)}" text-anchor="${anchor}">${esc(fmtCompact(n.value))}</text>
      </g>`);
    }

    this.sankeyCanvas.innerHTML = `<svg class="s2-sankey-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="4-column attribution flow Sankey diagram">
      <defs>${defs.join("")}</defs>
      <g class="s2-sankey-headers">${headersMarkup}</g>
      <g class="s2-sankey-links">${ribbonsMarkup.join("")}</g>
      <g class="s2-sankey-nodes">${nodesMarkup.join("")}</g>
    </svg>`;

    // Interactive path highlighting (upstream + downstream BFS) + tooltips + click cross-filter
    const svg = this.sankeyCanvas.querySelector<SVGSVGElement>("svg.s2-sankey-svg");
    if (!svg) return;

    const linkEls = Array.from(svg.querySelectorAll<SVGPathElement>(".s2-sankey-link"));
    const nodeEls = Array.from(svg.querySelectorAll<SVGGElement>(".s2-sankey-node"));

    const collectConnected = (startNodeIds: string[]) => {
      const visitedNodes = new Set<string>(startNodeIds);
      const visitedLinks = new Set<number>();

      // Downstream BFS
      const qDown = [...startNodeIds];
      while (qDown.length > 0) {
        const cur = qDown.shift()!;
        for (const lIdx of outgoingLinks.get(cur) ?? []) {
          visitedLinks.add(lIdx);
          const next = sortedLinks[lIdx].target;
          if (!visitedNodes.has(next)) {
            visitedNodes.add(next);
            qDown.push(next);
          }
        }
      }

      // Upstream BFS
      const qUp = [...startNodeIds];
      while (qUp.length > 0) {
        const cur = qUp.shift()!;
        for (const lIdx of incomingLinks.get(cur) ?? []) {
          visitedLinks.add(lIdx);
          const prev = sortedLinks[lIdx].source;
          if (!visitedNodes.has(prev)) {
            visitedNodes.add(prev);
            qUp.push(prev);
          }
        }
      }
      return { visitedNodes, visitedLinks };
    };

    const applyHighlight = (connectedNodes: Set<string>, connectedLinks: Set<number>, primaryLinkIdx = -1) => {
      svg.classList.add("is-highlighting");
      linkEls.forEach((el, idx) => {
        el.classList.toggle("is-connected", connectedLinks.has(idx));
        el.classList.toggle("is-primary", idx === primaryLinkIdx);
      });
      nodeEls.forEach((el) => {
        el.classList.toggle("is-connected", connectedNodes.has(el.dataset.nodeId ?? ""));
      });
    };

    const clearHighlight = () => {
      svg.classList.remove("is-highlighting");
      linkEls.forEach((el) => {
        el.classList.remove("is-connected", "is-primary");
      });
      nodeEls.forEach((el) => {
        el.classList.remove("is-connected");
      });
      this.sankeyTooltip.hidden = true;
    };

    const positionTip = (ev: MouseEvent) => {
      this.sankeyTooltip.hidden = false;
      const rect = this.sankeyWrap.getBoundingClientRect();
      let left = ev.clientX - rect.left + 14;
      let top = ev.clientY - rect.top - 16;
      const maxLeft = Math.max(8, rect.width - this.sankeyTooltip.offsetWidth - 10);
      const maxTop = Math.max(8, rect.height - this.sankeyTooltip.offsetHeight - 10);
      if (left > maxLeft) left = Math.max(8, ev.clientX - rect.left - this.sankeyTooltip.offsetWidth - 14);
      this.sankeyTooltip.style.left = `${Math.max(8, Math.min(maxLeft, left))}px`;
      this.sankeyTooltip.style.top = `${Math.max(8, Math.min(maxTop, top))}px`;
    };

    nodeEls.forEach((el) => {
      const id = el.dataset.nodeId ?? "";
      const ln = layoutNodes.get(id);
      if (!ln) return;
      const n = ln.node;

      const onEnter = (ev: MouseEvent) => {
        const { visitedNodes, visitedLinks } = collectConnected([id]);
        applyHighlight(visitedNodes, visitedLinks);
        const shareOfTotal = data.totalEvents > 0 ? (n.value / data.totalEvents) * 100 : 0;
        this.sankeyTooltip.innerHTML = `
          <div class="s2-tip-title" style="display:flex;align-items:center;gap:0.4rem">
            <span style="width:9px;height:9px;border-radius:50%;background:${ln.color};display:inline-block"></span>
            ${esc(n.label)}
          </div>
          <dl class="chart-tooltip-stats">
            <dt>Stage</dt><dd>${esc(COLUMN_HEADERS[n.column])}</dd>
            <dt>Events</dt><dd>${fmtNum(n.value)}</dd>
            <dt>Share of flow</dt><dd>${shareOfTotal.toFixed(1)}%</dd>
          </dl>
          ${n.filterKey && n.filterValue ? `<div class="s2-tip-hint">Click to cross-filter dashboard</div>` : ""}`;
        positionTip(ev);
      };

      el.addEventListener("mouseenter", onEnter);
      el.addEventListener("mousemove", positionTip);
      el.addEventListener("mouseleave", clearHighlight);

      if (n.filterKey && n.filterValue) {
        const triggerFilter = () => {
          this.callbacks.onCrossFilter(n.filterKey!, n.filterValue!);
        };
        el.addEventListener("click", triggerFilter);
        el.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter" || ev.key === " ") {
            ev.preventDefault();
            triggerFilter();
          }
        });
      }
    });

    linkEls.forEach((el, idx) => {
      const link = sortedLinks[idx];
      const src = layoutNodes.get(link.source);
      const tgt = layoutNodes.get(link.target);
      if (!src || !tgt) return;

      const onEnter = (ev: MouseEvent) => {
        const { visitedNodes, visitedLinks } = collectConnected([link.source, link.target]);
        visitedLinks.add(idx);
        applyHighlight(visitedNodes, visitedLinks, idx);

        const srcShare = src.node.value > 0 ? (link.value / src.node.value) * 100 : 0;
        const totShare = data.totalEvents > 0 ? (link.value / data.totalEvents) * 100 : 0;
        this.sankeyTooltip.innerHTML = `
          <div class="s2-tip-title">${esc(src.node.label)} → ${esc(tgt.node.label)}</div>
          <dl class="chart-tooltip-stats">
            <dt>Events</dt><dd>${fmtNum(link.value)}</dd>
            <dt>% of ${esc(truncateLabel(src.node.label, 14))}</dt><dd>${srcShare.toFixed(1)}%</dd>
            <dt>% of total flow</dt><dd>${totShare.toFixed(1)}%</dd>
          </dl>`;
        positionTip(ev);
      };

      el.addEventListener("mouseenter", onEnter);
      el.addEventListener("mousemove", positionTip);
      el.addEventListener("mouseleave", clearHighlight);
    });
  }

  public renderSourceMatrix(rows: SourceFunnelRow[] | null) {
    const groupTitles: Record<FunnelGroupBy, string> = {
      source: "Channel / Source",
      campaign: "Campaign",
      ad: "Ad / Creative",
      placement: "Placement",
      country: "Country"
    };
    if (this.matrixColHead) {
      this.matrixColHead.textContent = groupTitles[this.activeGroup] ?? "Source";
    }

    if (!rows || rows.length === 0) {
      this.matrixBody.innerHTML = `<tr><td colspan="11" class="muted">No ${groupTitles[this.activeGroup].toLowerCase()} funnel rows recorded in this window yet.</td></tr>`;
      return;
    }

    const filterKeyForGroup: Partial<Record<FunnelGroupBy, "source" | "campaign" | "country">> = {
      source: "source",
      campaign: "campaign",
      country: "country"
    };
    const filterKey = filterKeyForGroup[this.activeGroup];

    this.matrixBody.innerHTML = rows
      .slice(0, 30)
      .map((r) => {
        const displayLabel =
          this.activeGroup === "country" && r.key.length === 2
            ? `${countryFlag(r.key)} ${getCountryName(r.key)}`
            : r.label || r.key || "Unknown";

        const viewPct = Math.max(0, Math.min(100, (r.viewRate ?? 0) * 100));
        const audioPct = Math.max(0, Math.min(100, (r.audioRate ?? 0) * 100));
        const ctrPct = Math.max(0, Math.min(100, (r.tapCtr ?? 0) * 100));
        const handoffPct = Math.max(0, Math.min(100, (r.handoffRate ?? 0) * 100));
        const cleanPct = Math.max(0, Math.min(100, (r.cleanShare ?? 0) * 100));
        const intent = Math.round(r.avgIntentScore ?? 0);
        const intentClass = intent >= 65 ? "is-positive" : intent >= 35 ? "is-accent" : "is-notice";

        const isSelected = Boolean(filterKey && this.activeFilters[filterKey] === r.key);
        const rowAttrs =
          filterKey && r.key
            ? `class="is-clickable ${isSelected ? "is-selected" : ""}" data-matrix-filter-key="${filterKey}" data-matrix-filter-val="${esc(r.key)}"`
            : "";

        const spendTxt = r.spend != null && r.spend > 0 ? fmtMoney(r.spend, this.currency) : "—";
        const cpaVal = r.costPerHandoff ?? r.costPerTap;
        const cpaTxt =
          cpaVal != null && cpaVal > 0
            ? `${fmtMoney(cpaVal, this.currency)}${r.costPerHandoff != null ? "/ho" : "/tap"}`
            : "—";

        return `<tr ${rowAttrs}>
          <td>
            <div class="s2-matrix-name">
              <strong>${esc(displayLabel)}</strong>
              ${r.avgDwellMs > 0 ? `<span class="s2-matrix-sub">Dwell ${fmtDuration(r.avgDwellMs)}</span>` : ""}
            </div>
          </td>
          <td class="num">${fmtNum(r.landingHits)}</td>
          <td class="num">
            <div class="s2-spark-cell">
              <span>${fmtNum(r.verifiedViews)}</span>
              <span class="s2-spark-pct">${viewPct.toFixed(0)}%</span>
              <div class="s2-mini-track"><div style="width:${viewPct.toFixed(1)}%;background:var(--s2-accent)"></div></div>
            </div>
          </td>
          <td class="num">
            <div class="s2-spark-cell">
              <span>${fmtNum(r.audioPlays)}</span>
              <span class="s2-spark-pct">${audioPct.toFixed(0)}%</span>
              <div class="s2-mini-track"><div style="width:${audioPct.toFixed(1)}%;background:var(--s2-viz-fuchsia)"></div></div>
            </div>
          </td>
          <td class="num" style="color:var(--s2-positive);font-weight:650">${fmtNum(r.qualifiedTaps)}</td>
          <td class="num">
            <div class="s2-spark-cell">
              <strong>${ctrPct.toFixed(1)}%</strong>
              <div class="s2-mini-track"><div style="width:${Math.min(100, ctrPct).toFixed(1)}%;background:var(--s2-positive)"></div></div>
            </div>
          </td>
          <td class="num">
            <div class="s2-spark-cell">
              <span>${fmtNum(r.appHandoffs)}</span>
              <span class="s2-spark-pct">${handoffPct.toFixed(0)}%</span>
              <div class="s2-mini-track"><div style="width:${handoffPct.toFixed(1)}%;background:var(--s2-viz-cyan)"></div></div>
            </div>
          </td>
          <td class="num"><span class="s2-intent-pill ${intentClass}">${intent > 0 ? intent : "—"}</span></td>
          <td class="num">${r.landingHits > 0 ? `${cleanPct.toFixed(0)}%` : "—"}</td>
          <td class="num">${spendTxt}</td>
          <td class="num">${cpaTxt}</td>
        </tr>`;
      })
      .join("");
  }
}

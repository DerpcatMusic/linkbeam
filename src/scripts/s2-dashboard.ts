import { createGeoExplorer, formatCountryName, type GeoExplorerPayload } from "./s2-geo-map";
import {
  S2AttributionFlowController,
  S2TaperedFunnelController,
  type AttributionSankeyData,
  type ConversionFunnelData,
  type FunnelGroupBy,
  type MetaTotalsData,
  type SourceFunnelRow
} from "./s2-funnel-viz";

interface BootstrapData {
  linkId: string;
  linkName: string;
  slug: string;
  trackId: string;
  isrc: string;
  mode: string;
  publicUrl: string;
  currency: string;
  conversionValue: number;
  clickEventName: string;
  destinations: Record<string, string>;
  initialFunnel: { pageViews: number; viewContents: number; tapRate: number };
  initialUniqueVisitors: number;
  initialTimeseries: TimeseriesRow[];
  initialHeatmap: { cells: Array<{ weekday: number; hour: number; count: number }>; max: number; total: number };
}

interface TimeseriesRow {
  day: string;
  views: number;
  clicks: number;
  presaves?: number;
  audioPlays?: number;
  appHandoffs?: number;
}

interface DashboardFilters {
  granularity: "daily" | "hourly";
  days: 7 | 30 | 90;
  hours: 24 | 48 | 168;
  unique: boolean;
  country: string;
  city: string;
  platform: string;
  campaign: string;
  quality: string;
  source: string;
  funnelGroup: FunnelGroupBy;
}

const DSP_COLORS: Record<string, string> = {
  spotify: "#1db954",
  apple: "#fa243c",
  youtube: "#ff0033",
  soundcloud: "#ff5500",
  bandcamp: "#1da0c3",
  deezer: "#a238ff",
  tidal: "#00c8d7",
  amazon: "#00a8e1",
  other: "#5c7cfa"
};

const esc = (v: unknown): string =>
  String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const fmtNum = (n: unknown): string => Number(n ?? 0).toLocaleString("en-US");

const toast = (msg: string, variant = "neutral") =>
  (window as unknown as { s2Toast?: (m: string, v?: string) => void }).s2Toast?.(msg, variant);

function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0s";
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const m = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${m}m ${rem}s`;
}

function formatMoney(amount: number, currency = "USD"): string {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 2 }).format(amount);
  } catch {
    return `$${amount.toFixed(2)}`;
  }
}

class S2TimeseriesCanvas {
  private canvas: HTMLCanvasElement;
  private tooltip: HTMLElement;
  private deltaEl: HTMLElement | null;
  private series: TimeseriesRow[] = [];
  private isHourly = false;
  private showAudio = false;
  private showHandoffs = false;
  private hoverIdx = -1;

  constructor(canvas: HTMLCanvasElement, tooltip: HTMLElement, deltaEl: HTMLElement | null) {
    this.canvas = canvas;
    this.tooltip = tooltip;
    this.deltaEl = deltaEl;
    this.bindEvents();
  }

  private bindEvents() {
    const ro = new ResizeObserver(() => this.draw());
    if (this.canvas.parentElement) ro.observe(this.canvas.parentElement);

    const mo = new MutationObserver(() => this.draw());
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-s2-theme"] });

    this.canvas.addEventListener("mousemove", (ev) => this.handlePointer(ev.clientX));
    this.canvas.addEventListener("touchmove", (ev) => {
      if (ev.touches[0]) this.handlePointer(ev.touches[0].clientX);
    }, { passive: true });
    this.canvas.addEventListener("mouseleave", () => {
      this.hoverIdx = -1;
      this.tooltip.hidden = true;
      this.draw();
    });
  }

  public setSeriesVisibility(opts: { audio?: boolean; handoffs?: boolean }) {
    if (opts.audio !== undefined) this.showAudio = opts.audio;
    if (opts.handoffs !== undefined) this.showHandoffs = opts.handoffs;
    this.draw();
  }

  public setData(series: TimeseriesRow[], isHourly: boolean) {
    this.series = series ?? [];
    this.isHourly = isHourly;
    this.hoverIdx = -1;
    this.tooltip.hidden = true;
    this.updateDeltaBadge();
    this.draw();
  }

  private updateDeltaBadge() {
    if (!this.deltaEl) return;
    if (this.series.length < 4) {
      this.deltaEl.hidden = true;
      return;
    }
    const mid = Math.floor(this.series.length / 2);
    const prevClicks = this.series.slice(0, mid).reduce((s, r) => s + (r.clicks || 0), 0);
    const currClicks = this.series.slice(mid).reduce((s, r) => s + (r.clicks || 0), 0);
    if (prevClicks === 0 && currClicks === 0) {
      this.deltaEl.hidden = true;
      return;
    }
    const pct = prevClicks === 0 ? 100 : ((currClicks - prevClicks) / prevClicks) * 100;
    const sign = pct >= 0 ? "+" : "";
    this.deltaEl.hidden = false;
    this.deltaEl.textContent = `${sign}${pct.toFixed(0)}% taps vs prior half`;
    this.deltaEl.className = `badge ${pct >= 0 ? "success" : "danger"}`;
  }

  private handlePointer(clientX: number) {
    if (this.series.length === 0) return;
    const rect = this.canvas.getBoundingClientRect();
    const padLeft = 42;
    const padRight = 16;
    const plotW = Math.max(1, rect.width - padLeft - padRight);
    const relX = Math.max(0, Math.min(plotW, clientX - rect.left - padLeft));
    const idx = this.series.length === 1
      ? 0
      : Math.round((relX / plotW) * (this.series.length - 1));
    if (idx !== this.hoverIdx) {
      this.hoverIdx = idx;
      this.draw();
    }
    const row = this.series[idx];
    if (!row) return;
    const ctr = row.views > 0 ? `${((row.clicks / row.views) * 100).toFixed(1)}%` : "—";
    const label = this.isHourly ? `${row.day.slice(5, 16).replace("T", " ")} UTC` : row.day;
    this.tooltip.innerHTML = `
      <div class="chart-tooltip-title">${esc(label)}</div>
      <dl class="chart-tooltip-stats">
        <dt style="color:#5c7cfa">Verified views</dt><dd>${fmtNum(row.views)}</dd>
        <dt style="color:#33ab84">Qualified taps</dt><dd>${fmtNum(row.clicks)}</dd>
        <dt>Tap rate</dt><dd>${ctr}</dd>
        ${this.showAudio && row.audioPlays !== undefined ? `<dt style="color:#cc5de8">Audio plays</dt><dd>${fmtNum(row.audioPlays)}</dd>` : ""}
        ${this.showHandoffs && row.appHandoffs !== undefined ? `<dt style="color:#22b8cf">App handoffs</dt><dd>${fmtNum(row.appHandoffs)}</dd>` : ""}
      </dl>`;
    this.tooltip.hidden = false;
    const tipX = Math.min(rect.width - this.tooltip.offsetWidth - 10, Math.max(10, clientX - rect.left + 14));
    this.tooltip.style.left = `${tipX}px`;
    this.tooltip.style.top = "12px";
  }

  public draw() {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const width = Math.max(280, parent.clientWidth);
    const height = 250;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    this.canvas.style.width = `${width}px`;
    this.canvas.style.height = `${height}px`;

    const ctx = this.canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const styles = getComputedStyle(document.documentElement);
    const borderCol = styles.getPropertyValue("--s2-border").trim() || "rgba(255,255,255,0.08)";
    const mutedCol = styles.getPropertyValue("--s2-text-muted").trim() || "#7a7a7a";
    const bgCol = styles.getPropertyValue("--s2-bg-layer-1").trim() || "#1d1d1d";

    const pad = { top: 18, right: 16, bottom: 28, left: 42 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    if (this.series.length === 0) {
      ctx.fillStyle = mutedCol;
      ctx.font = "500 13px ui-sans-serif, system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("No traffic events recorded in this window yet.", width / 2, height / 2);
      return;
    }

    const maxVal = Math.max(
      4,
      ...this.series.map((r) =>
        Math.max(
          r.views || 0,
          r.clicks || 0,
          this.showAudio ? (r.audioPlays || 0) : 0,
          this.showHandoffs ? (r.appHandoffs || 0) : 0
        )
      )
    );

    const xAt = (i: number) =>
      this.series.length === 1 ? pad.left + plotW / 2 : pad.left + (i / (this.series.length - 1)) * plotW;
    const yAt = (v: number) => pad.top + plotH - (v / maxVal) * plotH;

    // Horizontal gridlines + Y labels
    ctx.strokeStyle = borderCol;
    ctx.lineWidth = 1;
    ctx.fillStyle = mutedCol;
    ctx.font = "500 11px ui-sans-serif, system-ui, sans-serif";
    ctx.textAlign = "right";
    for (let step = 0; step <= 4; step++) {
      const y = pad.top + (plotH * step) / 4;
      const val = Math.round(maxVal * (1 - step / 4));
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(width - pad.right, y);
      ctx.stroke();
      ctx.fillText(val >= 1000 ? `${(val / 1000).toFixed(1)}k` : String(val), pad.left - 8, y + 4);
    }

    // X axis labels
    ctx.textAlign = "center";
    const labelCount = Math.min(6, this.series.length);
    for (let i = 0; i < labelCount; i++) {
      const idx = labelCount === 1 ? 0 : Math.round((i / (labelCount - 1)) * (this.series.length - 1));
      const raw = this.series[idx]?.day ?? "";
      const txt = this.isHourly ? raw.slice(11, 16) : raw.slice(5);
      ctx.fillText(txt, xAt(idx), height - 8);
    }

    const drawSeries = (getter: (r: TimeseriesRow) => number, color: string, fillAlpha: number, dash: number[] = []) => {
      const pts = this.series.map((r, i) => [xAt(i), yAt(getter(r))] as [number, number]);
      if (pts.length === 0) return;

      if (fillAlpha > 0) {
        const grad = ctx.createLinearGradient(0, pad.top, 0, pad.top + plotH);
        grad.addColorStop(0, `${color}${Math.round(fillAlpha * 255).toString(16).padStart(2, "0")}`);
        grad.addColorStop(1, `${color}00`);
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pad.top + plotH);
        pts.forEach(([x, y]) => ctx.lineTo(x, y));
        ctx.lineTo(pts[pts.length - 1][0], pad.top + plotH);
        ctx.closePath();
        ctx.fillStyle = grad;
        ctx.fill();
      }

      ctx.save();
      ctx.setLineDash(dash);
      ctx.beginPath();
      pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.2;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.stroke();
      ctx.restore();
    };

    drawSeries((r) => r.views || 0, "#3b63fb", 0.22);
    drawSeries((r) => r.clicks || 0, "#33ab84", 0.18);
    if (this.showAudio) drawSeries((r) => r.audioPlays || 0, "#cc5de8", 0.08, [5, 4]);
    if (this.showHandoffs) drawSeries((r) => r.appHandoffs || 0, "#22b8cf", 0.08, [3, 3]);

    // Hover crosshair + dots
    if (this.hoverIdx >= 0 && this.hoverIdx < this.series.length) {
      const hx = xAt(this.hoverIdx);
      const row = this.series[this.hoverIdx];
      ctx.save();
      ctx.strokeStyle = mutedCol;
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hx, pad.top);
      ctx.lineTo(hx, pad.top + plotH);
      ctx.stroke();
      ctx.restore();

      const drawDot = (val: number, color: string) => {
        ctx.beginPath();
        ctx.arc(hx, yAt(val), 4.5, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = bgCol;
        ctx.stroke();
      };
      drawDot(row.views || 0, "#3b63fb");
      drawDot(row.clicks || 0, "#33ab84");
      if (this.showAudio) drawDot(row.audioPlays || 0, "#cc5de8");
      if (this.showHandoffs) drawDot(row.appHandoffs || 0, "#22b8cf");
    }
  }
}

function initDashboard() {
  const bootEl = document.getElementById("s2AnalyticsBootstrap");
  if (!bootEl) return;
  const boot: BootstrapData = JSON.parse(bootEl.textContent || "{}");

  const filters: DashboardFilters = {
    granularity: "daily",
    days: 7,
    hours: 24,
    unique: false,
    country: "",
    city: "",
    platform: "",
    campaign: "",
    quality: "",
    source: "",
    funnelGroup: "source"
  };

  let fetchSeq = 0;

  const canvasEl = document.querySelector<HTMLCanvasElement>("#s2TimeseriesCanvas");
  const tooltipEl = document.querySelector<HTMLElement>("#s2ChartTooltip");
  const deltaEl = document.querySelector<HTMLElement>("#s2ChartDelta");
  const chart = canvasEl && tooltipEl ? new S2TimeseriesCanvas(canvasEl, tooltipEl, deltaEl) : null;

  const funnelRoot = document.querySelector<HTMLElement>("#s2FunnelSection");
  const taperedFunnel = funnelRoot ? new S2TaperedFunnelController(funnelRoot) : null;

  const attributionFlowRoot = document.querySelector<HTMLElement>("#s2AttributionFlow");
  const attributionFlow = attributionFlowRoot
    ? new S2AttributionFlowController(attributionFlowRoot, {
        onCrossFilter: (filterKey, filterValue) => {
          if (filterKey === "country") {
            const next = filters.country === filterValue ? "" : filterValue;
            filters.country = next;
            filters.city = "";
          } else {
            filters[filterKey] = filters[filterKey] === filterValue ? "" : filterValue;
          }
          void refreshAll();
        },
        onFunnelGroupChange: (group) => {
          filters.funnelGroup = group;
          void refreshAll();
        }
      })
    : null;

  const geoRoot = document.querySelector<HTMLElement>("#s2GeoExplorer");
  const geoExplorer = geoRoot
    ? createGeoExplorer(geoRoot, {
        onSelectCountry: (country) => {
          filters.country = country;
          filters.city = "";
          void refreshAll();
        },
        onSelectCity: (city, country) => {
          if (country) filters.country = country;
          filters.city = city;
          void refreshAll();
        },
        onReset: () => {
          filters.country = "";
          filters.city = "";
          void refreshAll();
        }
      })
    : null;

  // Initial zero-latency paint from SSR bootstrap
  if (chart) chart.setData(boot.initialTimeseries, false);
  renderHeatmap(boot.initialHeatmap);

  // Rail section switching (supports shared panels via space-separated data-s2-panels)
  const railBtns = document.querySelectorAll<HTMLButtonElement>("[data-rail-section]");
  const panels = document.querySelectorAll<HTMLElement>("[data-s2-panel], [data-s2-panels]");

  function setSection(section: string) {
    for (const btn of railBtns) {
      const active = btn.dataset.railSection === section;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-current", active ? "page" : "false");
    }
    for (const panel of panels) {
      const raw = panel.dataset.s2Panels || panel.dataset.s2Panel || "";
      const list = raw.split(/\s+/).filter(Boolean);
      panel.hidden = !list.includes(section);
    }
    if (section === "overview") chart?.draw();
  }

  for (const btn of railBtns) {
    btn.addEventListener("click", () => {
      if (btn.dataset.railSection) setSection(btn.dataset.railSection);
    });
  }

  // Global control bar bindings
  const granGroup = document.querySelector<HTMLElement>("#s2GranularityGroup");
  const dayRangeGroup = document.querySelector<HTMLElement>("#s2DayRangeGroup");
  const hourRangeGroup = document.querySelector<HTMLElement>("#s2HourRangeGroup");
  const countGroup = document.querySelector<HTMLElement>("#s2CountModeGroup");
  const chipBar = document.querySelector<HTMLElement>("#s2FilterChips");
  const refreshBtn = document.querySelector<HTMLButtonElement>("#s2RefreshBtn");

  function syncToolbarUi() {
    const isHourly = filters.granularity === "hourly";
    if (dayRangeGroup) dayRangeGroup.hidden = isHourly;
    if (hourRangeGroup) hourRangeGroup.hidden = !isHourly;
    if (countGroup) countGroup.hidden = isHourly;

    for (const btn of granGroup?.querySelectorAll<HTMLButtonElement>("[data-granularity]") ?? []) {
      const on = btn.dataset.granularity === filters.granularity;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-pressed", String(on));
    }
    for (const btn of dayRangeGroup?.querySelectorAll<HTMLButtonElement>("[data-days]") ?? []) {
      const on = Number(btn.dataset.days) === filters.days;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-pressed", String(on));
    }
    for (const btn of hourRangeGroup?.querySelectorAll<HTMLButtonElement>("[data-hours]") ?? []) {
      const on = Number(btn.dataset.hours) === filters.hours;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-pressed", String(on));
    }
    for (const btn of countGroup?.querySelectorAll<HTMLButtonElement>("[data-unique]") ?? []) {
      const on = (btn.dataset.unique === "1") === filters.unique;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-pressed", String(on));
    }
    renderFilterChips();
  }

  function renderFilterChips() {
    if (!chipBar) return;
    const chips: Array<{ key: keyof DashboardFilters; label: string }> = [];
    if (filters.source) chips.push({ key: "source", label: `Channel: ${filters.source}` });
    if (filters.country) chips.push({ key: "country", label: `Country: ${formatCountryName(filters.country)}` });
    if (filters.city) chips.push({ key: "city", label: `City: ${filters.city}` });
    if (filters.platform) chips.push({ key: "platform", label: `DSP: ${filters.platform}` });
    if (filters.campaign) chips.push({ key: "campaign", label: `Campaign: ${filters.campaign}` });
    if (filters.quality) chips.push({ key: "quality", label: `Quality: ${filters.quality}` });

    chipBar.hidden = chips.length === 0;
    chipBar.innerHTML = chips
      .map(
        (c) => `<span class="s2-chip">${esc(c.label)}<button type="button" data-clear-filter="${c.key}" aria-label="Remove ${esc(c.label)}">×</button></span>`
      )
      .join("") + (chips.length > 1 ? '<button type="button" class="button ghost sm" data-clear-all-filters>Clear all</button>' : "");
  }

  granGroup?.addEventListener("click", (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>("[data-granularity]");
    if (!btn) return;
    filters.granularity = btn.dataset.granularity === "hourly" ? "hourly" : "daily";
    void refreshAll();
  });

  dayRangeGroup?.addEventListener("click", (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>("[data-days]");
    if (!btn) return;
    filters.days = (Number(btn.dataset.days) as 7 | 30 | 90) || 7;
    void refreshAll();
  });

  hourRangeGroup?.addEventListener("click", (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>("[data-hours]");
    if (!btn) return;
    filters.hours = (Number(btn.dataset.hours) as 24 | 48 | 168) || 24;
    void refreshAll();
  });

  countGroup?.addEventListener("click", (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>("[data-unique]");
    if (!btn) return;
    filters.unique = btn.dataset.unique === "1";
    void refreshAll();
  });

  chipBar?.addEventListener("click", (e) => {
    const target = e.target as Element;
    if (target.closest("[data-clear-all-filters]")) {
      filters.country = "";
      filters.city = "";
      filters.platform = "";
      filters.campaign = "";
      filters.quality = "";
      filters.source = "";
      void refreshAll();
      return;
    }
    const btn = target.closest<HTMLButtonElement>("[data-clear-filter]");
    if (!btn) return;
    const key = btn.dataset.clearFilter as keyof DashboardFilters;
    if (key === "country") {
      filters.country = "";
      filters.city = "";
    } else if (key === "city" || key === "platform" || key === "campaign" || key === "quality" || key === "source") {
      filters[key] = "";
    }
    void refreshAll();
  });

  refreshBtn?.addEventListener("click", () => {
    void refreshAll(true);
  });

  // Series overlay toggles on chart
  const audioToggle = document.querySelector<HTMLInputElement>("#s2ToggleAudioSeries");
  const handoffToggle = document.querySelector<HTMLInputElement>("#s2ToggleHandoffSeries");
  audioToggle?.addEventListener("change", () => chart?.setSeriesVisibility({ audio: audioToggle.checked }));
  handoffToggle?.addEventListener("change", () => chart?.setSeriesVisibility({ handoffs: handoffToggle.checked }));

  function renderHeatmap(heatmap: { cells?: Array<{ weekday: number; hour: number; count: number }>; max?: number; total?: number } | null) {
    const grid = document.querySelector<HTMLElement>("#s2HeatmapGrid");
    if (!grid) return;
    const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const cells = heatmap?.cells ?? [];
    const max = Math.max(1, heatmap?.max ?? 1);
    const map = new Map<string, number>();
    for (const c of cells) map.set(`${c.weekday}-${c.hour}`, c.count);

    let html = '<div class="hm-row hm-head"><span></span>';
    for (let h = 0; h < 24; h += 3) html += `<span class="hm-hr" style="grid-column:span 3">${String(h).padStart(2, "0")}h</span>`;
    html += "</div>";
    for (let d = 0; d < 7; d++) {
      html += `<div class="hm-row"><span class="hm-day">${days[d]}</span>`;
      for (let h = 0; h < 24; h++) {
        const count = map.get(`${d}-${h}`) ?? 0;
        const alpha = count === 0 ? 0.06 : Math.min(0.95, 0.2 + (count / max) * 0.78);
        html += `<span class="hm-cell" title="${days[d]} ${String(h).padStart(2, "0")}:00 UTC · ${count} taps" style="background:rgba(59,99,251,${alpha.toFixed(2)})"></span>`;
      }
      html += "</div>";
    }
    grid.innerHTML = html;
  }

  function renderBarBreakdown(
    containerId: string,
    rows: Array<{ label?: string; platform?: string; country?: string; count?: number; clicks?: number; share?: number }>,
    opts: { clickableKey?: "platform" | "campaign"; colorMap?: Record<string, string>; defaultColor?: string } = {}
  ) {
    const el = document.getElementById(containerId);
    if (!el) return;
    if (!rows || rows.length === 0) {
      el.innerHTML = '<p class="muted" style="margin:0;font-size:0.82rem">No data recorded yet.</p>';
      return;
    }
    const max = Math.max(1, ...rows.map((r) => Number(r.count ?? r.clicks ?? 0)));
    el.innerHTML = rows.slice(0, 10).map((r) => {
      const rawKey = String(r.platform ?? r.label ?? r.country ?? "Unknown");
      const label = r.label || r.platform || r.country || "Unknown";
      const val = Number(r.count ?? r.clicks ?? 0);
      const pct = Math.max(3, Math.round((val / max) * 100));
      const shareStr = r.share !== undefined ? `${(r.share * 100).toFixed(0)}%` : "";
      const color = opts.colorMap?.[rawKey.toLowerCase()] ?? opts.defaultColor ?? "var(--s2-accent)";
      const clickAttrs = opts.clickableKey
        ? `data-cross-filter="${opts.clickableKey}" data-cross-val="${esc(rawKey)}" class="s2-breakdown-row is-clickable"`
        : 'class="s2-breakdown-row"';
      return `<div ${clickAttrs}>
        <div class="s2-breakdown-head">
          <span class="s2-breakdown-name">${esc(label)}</span>
          <span class="s2-breakdown-val tabular-nums">${fmtNum(val)}${shareStr ? ` · ${shareStr}` : ""}</span>
        </div>
        <div class="s2-bar-track"><div class="s2-bar-fill" style="width:${pct}%;background:${color}"></div></div>
      </div>`;
    }).join("");
  }

  document.addEventListener("click", (event) => {
    const target = event.target as Element;
    const cross = target.closest<HTMLElement>("[data-cross-filter]");
    if (!cross) return;
    const key = cross.dataset.crossFilter as "platform" | "campaign" | "quality" | "source";
    const val = cross.dataset.crossVal ?? "";
    if (!key || !val) return;
    filters[key] = filters[key] === val ? "" : val;
    void refreshAll();
  });

  function renderFunnelAndIntent(data: Record<string, any>) {
    const f = data.conversionFunnel ?? {};
    const coreF = data.funnel ?? {};
    const sa = data.streamAttribution ?? {};

    const funnelData: ConversionFunnelData = {
      landingHits: Number(f.landingHits ?? f.landings ?? coreF.pageViews ?? 0),
      verifiedViews: Number(f.verifiedViews ?? f.views ?? coreF.pageViews ?? 0),
      audioPlays: Number(f.audioPlays ?? f.audioPreviews ?? 0),
      qualifiedTaps: Number(f.qualifiedTaps ?? f.clicks ?? coreF.viewContents ?? 0),
      appHandoffs: Number(f.appHandoffs ?? 0),
      presaves: Number(f.presaves ?? f.preSaves ?? 0),
      avgDwellMs: Number(f.avgDwellMs ?? 0),
      avgAudioMs: Number(f.avgAudioMs ?? 0),
      avgIntentScore: Number(f.avgIntentScore ?? 0),
      repeatFanRate: f.repeatFanRate !== undefined ? Number(f.repeatFanRate) : undefined,
      botFilteredHits: f.botFilteredHits !== undefined ? Number(f.botFilteredHits) : undefined,
      bouncedTaps: f.bouncedTaps !== undefined ? Number(f.bouncedTaps) : undefined,
      webFallbackTaps: f.webFallbackTaps !== undefined ? Number(f.webFallbackTaps) : undefined,
      oauthPresaves: f.oauthPresaves !== undefined ? Number(f.oauthPresaves) : undefined,
      confirmedStreams: Number(f.confirmedStreams ?? sa.totalStreams ?? 0),
      estimatedRevenueUsd: Number(f.estimatedRevenueUsd ?? sa.totalRevenueUsd ?? 0)
    };

    const rawMeta = data.metaTotals ?? data.metaCampaigns?.insights?.totals ?? null;
    const metaTotals: MetaTotalsData | null =
      rawMeta && (Number(rawMeta.impressions ?? 0) > 0 || Number(rawMeta.spend ?? 0) > 0)
        ? {
            spend: Number(rawMeta.spend ?? 0),
            impressions: Number(rawMeta.impressions ?? 0),
            metaClicks: Number(rawMeta.metaClicks ?? rawMeta.clicks ?? 0),
            metaResults: Number(rawMeta.metaResults ?? rawMeta.results ?? 0),
            currency: String(rawMeta.currency ?? data.metaCampaigns?.currency ?? boot.currency ?? "USD")
          }
        : null;

    taperedFunnel?.render(funnelData, metaTotals);

    const intentScore = funnelData.avgIntentScore;
    const arc = document.getElementById("s2IntentArc");
    const scoreEl = document.getElementById("s2IntentScoreVal");
    if (scoreEl) scoreEl.textContent = intentScore > 0 ? `${Math.round(intentScore)}` : "—";
    if (arc) {
      const totalLen = 145;
      const offset = totalLen - (Math.max(0, Math.min(100, intentScore)) / 100) * totalLen;
      arc.setAttribute("stroke-dashoffset", offset.toFixed(1));
      arc.setAttribute("stroke", intentScore >= 65 ? "var(--s2-positive)" : intentScore >= 35 ? "var(--s2-accent)" : "var(--s2-notice)");
    }

    const dwellEl = document.getElementById("s2AvgDwellVal");
    const audioEl = document.getElementById("s2AvgAudioVal");
    const sfRateEl = document.getElementById("s2SuperfanRateVal");
    const multiEl = document.getElementById("s2MultiReleaseVal");

    if (dwellEl) dwellEl.textContent = formatDurationMs(funnelData.avgDwellMs);
    if (audioEl) audioEl.textContent = formatDurationMs(funnelData.avgAudioMs);

    const sf = data.superfans ?? {};
    const sfRate = sf.repeatRate ?? sf.superfanRate ?? funnelData.repeatFanRate ?? 0;
    if (sfRateEl) sfRateEl.textContent = sfRate > 0 ? `${(sfRate * 100).toFixed(1)}%` : "0%";
    if (multiEl) multiEl.textContent = fmtNum(sf.multiReleaseFans ?? sf.repeatVisitors ?? 0);
  }

  function renderTrafficQuality(tq: Record<string, any> | null) {
    const barEl = document.getElementById("s2QualityStackedBar");
    const cardsEl = document.getElementById("s2QualityCards");
    const webviewBar = document.getElementById("s2WebviewShareBar");
    const webviewLabel = document.getElementById("s2WebviewShareLabel");
    if (!barEl || !cardsEl) return;

    const clean = Number(tq?.clean ?? 0);
    const datacenter = Number(tq?.datacenter ?? 0);
    const tzMismatch = Number(tq?.tzMismatch ?? tq?.tz_mismatch ?? 0);
    const gpcAnon = Number((tq?.gpcLimited ?? tq?.gpc_limited ?? 0) + (tq?.euAnon ?? tq?.eu_anon ?? 0));
    const total = Math.max(1, clean + datacenter + tzMismatch + gpcAnon);

    const segments = [
      { key: "clean", label: "Clean Verified", count: clean, color: "var(--s2-positive)" },
      { key: "datacenter", label: "Datacenter / VPN Suppressed", count: datacenter, color: "var(--s2-negative)" },
      { key: "tz_mismatch", label: "Timezone Mismatch", count: tzMismatch, color: "var(--s2-notice)" },
      { key: "gpc_limited", label: "GPC / EU Privacy Anon", count: gpcAnon, color: "var(--s2-informative)" }
    ];

    barEl.innerHTML = segments
      .map((s) => `<span style="width:${((s.count / total) * 100).toFixed(2)}%;background:${s.color}" title="${s.label}: ${fmtNum(s.count)}"></span>`)
      .join("");

    cardsEl.innerHTML = segments
      .map((s) => {
        const pct = clean + datacenter + tzMismatch + gpcAnon > 0 ? ((s.count / total) * 100).toFixed(1) : "0.0";
        const active = filters.quality === s.key ? "is-selected" : "";
        return `<button type="button" class="s2-quality-pill ${active}" data-cross-filter="quality" data-cross-val="${s.key}">
          <span class="s2-q-dot" style="background:${s.color}"></span>
          <span class="s2-q-name">${s.label}</span>
          <strong class="tabular-nums">${fmtNum(s.count)}</strong>
          <span class="s2-q-pct tabular-nums">${pct}%</span>
        </button>`;
      })
      .join("");

    const inAppShare = Number(tq?.inAppBrowserShare ?? tq?.inAppShare ?? 0);
    const inAppPct = Math.max(0, Math.min(100, inAppShare * 100));
    if (webviewBar) webviewBar.style.width = `${inAppPct.toFixed(1)}%`;
    if (webviewLabel) webviewLabel.textContent = `${inAppPct.toFixed(1)}% In-App WebViews (IG / TikTok / FB) · ${(100 - inAppPct).toFixed(1)}% Standard Browsers`;
  }

  function renderStreamAttribution(sa: Record<string, any> | null) {
    const tbody = document.getElementById("s2StreamAttrRows");
    const totalsEl = document.getElementById("s2StreamAttrTotals");
    if (!tbody) return;

    const rows: Array<Record<string, any>> = Array.isArray(sa) ? sa : (sa?.byCountry ?? sa?.rows ?? []);
    const totStreams = Number(sa?.totalStreams ?? rows.reduce((s, r) => s + Number(r.streams ?? 0), 0));
    const totSaves = Number(sa?.totalSaves ?? rows.reduce((s, r) => s + Number(r.saves ?? 0), 0));
    const totRev = Number(sa?.totalRevenueUsd ?? sa?.estimatedRevenueUsd ?? rows.reduce((s, r) => s + Number(r.estimatedRevenueUsd ?? r.revenueUsd ?? 0), 0));
    const totClicks = Number(sa?.totalClicks ?? rows.reduce((s, r) => s + Number(r.clicks ?? 0), 0));
    const rpc = totClicks > 0 ? totRev / totClicks : 0;

    if (totalsEl) {
      totalsEl.innerHTML = `
        <span>Streams <strong>${fmtNum(totStreams)}</strong></span>
        <span>Saves <strong>${fmtNum(totSaves)}</strong></span>
        <span>Est. Revenue <strong>${formatMoney(totRev, "USD")}</strong></span>
        <span>Avg RPC <strong>${formatMoney(rpc, "USD")}</strong></span>
      `;
    }

    if (rows.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" class="muted">No DSP stream reports imported for this ISRC yet. Click “Import DSP Streams CSV” to join clicks with real streams & royalties.</td></tr>';
      return;
    }

    tbody.innerHTML = rows.slice(0, 20).map((r) => {
      const clicks = Number(r.clicks ?? 0);
      const streams = Number(r.streams ?? 0);
      const saves = Number(r.saves ?? 0);
      const rev = Number(r.estimatedRevenueUsd ?? r.revenueUsd ?? 0);
      const rowRpc = clicks > 0 ? rev / clicks : Number(r.rpc ?? 0);
      return `<tr>
        <td><strong>${esc(formatCountryName(String(r.country ?? "")))}</strong></td>
        <td class="num">${fmtNum(clicks)}</td>
        <td class="num" style="color:var(--s2-accent-hover);font-weight:650">${fmtNum(streams)}</td>
        <td class="num">${fmtNum(saves)}</td>
        <td class="num" style="color:var(--s2-positive);font-weight:650">${formatMoney(rev, "USD")}</td>
        <td class="num">${formatMoney(rowRpc, "USD")}</td>
      </tr>`;
    }).join("");
  }

  function renderMetaAndCapi(data: Record<string, any>) {
    const md = data.metaDelivery ?? {};
    const networksEl = document.getElementById("s2CapiNetworks");
    const logsEl = document.getElementById("s2CapiLogsBody");

    const byNet: Record<string, { sent: number; failed: number }> = md.byNetwork ?? {
      meta: { sent: Number(md.delivery?.sent ?? md.sent ?? 0), failed: Number(md.delivery?.failed ?? md.failed ?? 0) },
      tiktok: { sent: 0, failed: 0 },
      google: { sent: 0, failed: 0 }
    };

    if (networksEl) {
      const items = [
        { id: "meta", name: "Meta CAPI", stats: byNet.meta ?? { sent: 0, failed: 0 } },
        { id: "tiktok", name: "TikTok Events API", stats: byNet.tiktok ?? { sent: 0, failed: 0 } },
        { id: "google", name: "Google GA4 MP", stats: byNet.google ?? { sent: 0, failed: 0 } }
      ];
      networksEl.innerHTML = items.map((item) => {
        const tot = item.stats.sent + item.stats.failed;
        const rate = tot > 0 ? `${((item.stats.sent / tot) * 100).toFixed(0)}%` : "—";
        return `<div class="s2-capi-net-card">
          <div class="s2-capi-net-head">
            <strong>${item.name}</strong>
            <span class="badge ${item.stats.failed > 0 ? "warn" : item.stats.sent > 0 ? "success" : "default"}">${tot > 0 ? `${rate} ok` : "Idle"}</span>
          </div>
          <div class="s2-capi-net-nums tabular-nums">
            <span>Sent: <strong style="color:var(--s2-positive)">${fmtNum(item.stats.sent)}</strong></span>
            <span>Failed: <strong style="color:var(--s2-negative)">${fmtNum(item.stats.failed)}</strong></span>
          </div>
        </div>`;
      }).join("");
    }

    const logs: Array<Record<string, any>> = md.logs ?? [];
    if (logsEl) {
      if (logs.length === 0) {
        logsEl.innerHTML = '<tr><td colspan="5" class="muted">No CAPI deliveries recorded for this link in the active window.</td></tr>';
      } else {
        logsEl.innerHTML = logs.slice(0, 20).map((row) => `<tr>
          <td class="tabular-nums">${esc(String(row.created_at ?? "").slice(0, 19))}</td>
          <td><span class="badge">${esc(String(row.network ?? "meta").toUpperCase())}</span></td>
          <td>${esc(row.event_name ?? row.kind ?? "")}</td>
          <td class="${esc(row.status ?? "")}">${esc(row.status ?? "")}</td>
          <td class="mono" data-sensitive>${esc(String(row.error_message ?? row.meta_trace_id ?? "—").slice(0, 48))}</td>
        </tr>`).join("");
      }
    }

    // Meta Campaign Spend / CPA Table
    const mcBody = document.getElementById("s2MetaCampaignsBody");
    const campaigns: Array<Record<string, any>> = Array.isArray(data.metaCampaigns)
      ? data.metaCampaigns
      : (data.metaCampaigns?.performance ?? []);
    const mcCurrency = String(data.metaTotals?.currency ?? data.metaCampaigns?.currency ?? boot.currency ?? "USD");
    if (mcBody) {
      if (campaigns.length === 0) {
        mcBody.innerHTML = '<tr><td colspan="5" class="muted">Connect Meta Ad Account ID in Settings to overlay live ad spend and cost per qualified tap.</td></tr>';
      } else {
        mcBody.innerHTML = campaigns.map((c) => `<tr>
          <td><strong>${esc(c.displayName ?? c.campaignName ?? c.campaignId ?? "Campaign")}</strong></td>
          <td class="num">${fmtNum(c.yourTaps ?? c.clicks ?? 0)}</td>
          <td class="num">${c.spend != null ? formatMoney(Number(c.spend), mcCurrency) : "—"}</td>
          <td class="num">${c.costPerTap != null ? formatMoney(Number(c.costPerTap), mcCurrency) : "—"}</td>
          <td class="num">${c.impressions != null ? fmtNum(c.impressions) : "—"}</td>
        </tr>`).join("");
      }
    }
  }

  function renderPresaves(ps: Record<string, any> | null) {
    const totalEl = document.getElementById("s2PsTotal");
    const savedEl = document.getElementById("s2PsSaved");
    const pendingEl = document.getElementById("s2PsPending");
    const premEl = document.getElementById("s2PsPremiumPct");
    const premBar = document.getElementById("s2PsPremiumBar");
    const countriesEl = document.getElementById("s2PsCountries");

    const total = Number(ps?.total ?? 0);
    const saved = Number(ps?.saved ?? 0);
    const pending = Number(ps?.pending ?? 0);
    const premShare = Number(ps?.premiumShare ?? (total > 0 ? Number(ps?.premiumCount ?? 0) / total : 0));

    if (totalEl) totalEl.textContent = fmtNum(total);
    if (savedEl) savedEl.textContent = fmtNum(saved);
    if (pendingEl) pendingEl.textContent = fmtNum(pending);
    if (premEl) premEl.textContent = total > 0 ? `${(premShare * 100).toFixed(0)}% Premium` : "—";
    if (premBar) premBar.style.width = `${Math.max(0, Math.min(100, premShare * 100)).toFixed(1)}%`;

    if (countriesEl) {
      const byC: Array<{ country: string; count: number }> = ps?.byCountry ?? [];
      if (byC.length === 0) {
        countriesEl.innerHTML = '<p class="muted" style="margin:0;font-size:0.82rem">No OAuth pre-saves authorized yet. Enable Native Spotify Pre-Save in Studio Editor.</p>';
      } else {
        renderBarBreakdown("s2PsCountries", byC.map((r) => ({ label: formatCountryName(r.country), count: r.count })), {
          defaultColor: "#1db954"
        });
      }
    }
  }

  async function refreshAll(manual = false) {
    const seq = ++fetchSeq;
    syncToolbarUi();
    refreshBtn?.classList.add("is-spinning");

    const params = new URLSearchParams({
      days: String(filters.days),
      granularity: filters.granularity,
      hours: String(filters.hours),
      unique: filters.unique ? "1" : "0",
      funnelGroup: filters.funnelGroup
    });
    if (filters.country) params.set("country", filters.country);
    if (filters.city) params.set("city", filters.city);
    if (filters.platform) params.set("platform", filters.platform);
    if (filters.campaign) params.set("campaign", filters.campaign);
    if (filters.quality) params.set("quality", filters.quality);
    if (filters.source) params.set("source", filters.source);

    const geoParams = new URLSearchParams({
      days: String(filters.granularity === "hourly" ? Math.max(1, Math.ceil(filters.hours / 24)) : filters.days)
    });
    if (filters.country) geoParams.set("country", filters.country);
    if (filters.platform) geoParams.set("platform", filters.platform);
    if (filters.source) geoParams.set("source", filters.source);

    try {
      const [analyticsRes, geoRes, presavesRes] = await Promise.all([
        fetch(`/api/admin/links/${boot.linkId}/analytics?${params.toString()}`, { credentials: "same-origin" }),
        fetch(`/api/admin/links/${boot.linkId}/geo?${geoParams.toString()}`, { credentials: "same-origin" }),
        fetch(`/api/admin/links/${boot.linkId}/presaves`, { credentials: "same-origin" })
      ]);
      if (seq !== fetchSeq) return;

      if (analyticsRes.ok) {
        const data = (await analyticsRes.json()) as Record<string, any>;
        // Top KPI Hero Strip
        const views = Number(data.funnel?.pageViews ?? 0);
        const taps = Number(data.funnel?.viewContents ?? 0);
        const ctr = views > 0 ? `${((taps / views) * 100).toFixed(1)}%` : "—";
        const uniq = Number(data.uniqueVisitors ?? 0);
        const rangeLabel = data.rangeLabel || (filters.granularity === "hourly" ? `Last ${filters.hours}h` : `Last ${filters.days}d`);

        const setTxt = (id: string, val: string) => {
          const el = document.getElementById(id);
          if (el) el.textContent = val;
        };
        setTxt("kpiViews", fmtNum(views));
        setTxt("kpiTaps", fmtNum(taps));
        setTxt("kpiCtr", ctr);
        setTxt("kpiUnique", fmtNum(uniq));
        setTxt("kpiRangeSub", `${rangeLabel} · ${filters.unique ? "unique" : "total"}`);
        setTxt("s2ChartSubtitle", `${filters.granularity === "hourly" ? "Hourly" : "Daily"} · ${rangeLabel} · interactive crosshair`);

        chart?.setData(data.timeseries ?? [], filters.granularity === "hourly");
        renderHeatmap(data.heatmap ?? null);
        renderFunnelAndIntent(data);
        renderTrafficQuality(data.trafficQuality ?? null);
        renderStreamAttribution(data.streamAttribution ?? null);
        renderMetaAndCapi(data);

        if (attributionFlow) {
          attributionFlow.setActiveFilters(
            {
              source: filters.source,
              campaign: filters.campaign,
              country: filters.country,
              platform: filters.platform
            },
            String(data.metaTotals?.currency ?? data.metaCampaigns?.currency ?? boot.currency ?? "USD")
          );
          attributionFlow.renderSankey((data.attributionSankey ?? null) as AttributionSankeyData | null);
          attributionFlow.renderSourceMatrix((data.sourceFunnels ?? null) as SourceFunnelRow[] | null);
        }

        // Breakdowns
        renderBarBreakdown(
          "s2PlatformBreakdown",
          (data.platforms ?? []).map((p: any) => ({
            platform: p.platform,
            label: p.label ?? p.platform,
            count: p.clicks ?? p.count ?? 0,
            share: p.share
          })),
          { clickableKey: "platform", colorMap: DSP_COLORS }
        );
        renderBarBreakdown("s2DeviceBreakdown", data.devices ?? [], { defaultColor: "var(--s2-viz-indigo)" });
        renderBarBreakdown("s2BrowserBreakdown", data.browsers ?? [], { defaultColor: "var(--s2-viz-cyan)" });
        renderBarBreakdown("s2OsBreakdown", data.os ?? [], { defaultColor: "var(--s2-viz-celery)" });
        renderBarBreakdown("s2CampaignBreakdown", data.campaigns ?? [], { clickableKey: "campaign", defaultColor: "var(--s2-accent)" });
        renderBarBreakdown("s2AdBreakdown", data.ads ?? [], { defaultColor: "var(--s2-viz-fuchsia)" });
        renderBarBreakdown("s2PlacementBreakdown", data.placements ?? [], { defaultColor: "var(--s2-viz-magenta)" });
        renderBarBreakdown("s2ReferrerBreakdown", data.referrers ?? [], { defaultColor: "var(--s2-viz-orange)" });
      }

      if (geoRes.ok && geoExplorer) {
        const geoData = (await geoRes.json()) as GeoExplorerPayload;
        geoExplorer.update(geoData, filters.country, filters.city);
      }

      if (presavesRes.ok) {
        const psData = (await presavesRes.json()) as Record<string, any>;
        renderPresaves(psData);
      }

      if (manual) toast("Analytics refreshed", "informative");
    } catch {
      if (manual) toast("Could not refresh analytics right now", "negative");
    } finally {
      refreshBtn?.classList.remove("is-spinning");
    }
  }

  // Stream Reports CSV Importer Modal
  const csvDialog = document.querySelector<HTMLDialogElement>("#s2StreamCsvDialog");
  const openCsvBtn = document.querySelector<HTMLButtonElement>("#s2OpenStreamCsvBtn");
  const csvForm = document.querySelector<HTMLFormElement>("#s2StreamCsvForm");
  const csvStatus = document.querySelector<HTMLElement>("#s2StreamCsvStatus");
  const csvFileInput = document.querySelector<HTMLInputElement>("#s2StreamCsvFile");
  const csvTextArea = document.querySelector<HTMLTextAreaElement>("#s2StreamCsvText");

  openCsvBtn?.addEventListener("click", () => {
    if (csvDialog && !csvDialog.open) csvDialog.showModal();
  });

  csvFileInput?.addEventListener("change", async () => {
    const file = csvFileInput.files?.[0];
    if (!file || !csvTextArea) return;
    csvTextArea.value = await file.text();
  });

  csvForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const csv = csvTextArea?.value.trim() ?? "";
    const defaultIsrc = document.querySelector<HTMLInputElement>("#s2StreamCsvIsrc")?.value.trim() ?? boot.isrc;
    const defaultPlatform = (document.querySelector("#s2StreamCsvPlatform") as HTMLSelectElement | null)?.value ?? "spotify";
    if (!csv) {
      if (csvStatus) csvStatus.textContent = "Paste CSV rows or select a CSV file first.";
      return;
    }
    if (csvStatus) csvStatus.textContent = "Importing stream reports…";
    try {
      const res = await fetch("/api/admin/stream-reports", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ csv, defaultIsrc, defaultPlatform })
      });
      const data = (await res.json().catch(() => ({}))) as { imported?: number; skipped?: number; error?: string };
      if (!res.ok) {
        if (csvStatus) csvStatus.textContent = data.error || "Import failed.";
        toast(data.error || "CSV import failed", "negative");
        return;
      }
      toast(`Imported ${data.imported ?? 0} rows (${data.skipped ?? 0} skipped)`, "positive");
      csvDialog?.close();
      if (csvTextArea) csvTextArea.value = "";
      if (csvStatus) csvStatus.textContent = "";
      void refreshAll();
    } catch {
      if (csvStatus) csvStatus.textContent = "Network error during import.";
    }
  });

  // Link Actions (Copy, Publish, Archive, Delete)
  document.querySelector("#copyUrl")?.addEventListener("click", async () => {
    await navigator.clipboard.writeText(boot.publicUrl);
    toast("Public share URL copied", "positive");
  });

  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-copy-url]")) {
    button.addEventListener("click", async () => {
      const value = button.dataset.copyUrl;
      if (!value) return;
      await navigator.clipboard.writeText(value);
      toast("Direct stream link copied", "positive");
    });
  }

  document.querySelector("#publishButton")?.addEventListener("click", async () => {
    const res = await fetch(`/api/admin/links/${boot.linkId}/publish`, { method: "POST" });
    const data = (await res.json().catch(() => ({}))) as { link?: { slug: string }; error?: string };
    if (res.ok) {
      toast(`Published at /${data.link?.slug ?? boot.slug}`, "positive");
    } else {
      toast(data.error || "Publish failed", "negative");
    }
  });

  document.querySelector("#archiveButton")?.addEventListener("click", async () => {
    const res = await fetch(`/api/admin/links/${boot.linkId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        trackId: boot.trackId,
        linkName: boot.linkName,
        slug: boot.slug,
        mode: boot.mode,
        destinations: boot.destinations,
        status: "archived"
      })
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (res.ok) toast("Link archived", "informative");
    else toast(data.error || "Archive failed", "negative");
  });

  document.querySelector("#deleteButton")?.addEventListener("click", async () => {
    const confirmed = prompt(`Delete “${boot.linkName}”? This removes the link and its analytics. Type DELETE to continue.`);
    if (confirmed !== "DELETE") return;
    const res = await fetch(`/api/admin/links/${boot.linkId}`, { method: "DELETE" });
    if (res.ok) {
      window.location.href = "/admin";
      return;
    }
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    toast(data.error || "Delete failed", "negative");
  });

  // Start initial async hydration immediately
  void refreshAll();
}

initDashboard();

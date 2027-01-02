// 100% REAL Natural Earth Interactive World Choropleth Map & Country -> Region -> City Explorer.
// Uses world-atlas/countries-110m.json + topojson-client + d3-geo (Natural Earth projection).
// IMPORTANT: Imported ONLY inside admin client bundles — never in public SSR fan pages or /admin/links/new.

import worldAtlas from "world-atlas/countries-110m.json";
import { feature } from "topojson-client";
import { geoGraticule10, geoNaturalEarth1, geoPath } from "d3-geo";
import {
  ALPHA2_TO_COUNTRY_NAME,
  MICROSTATE_COORDS,
  countryFlag,
  formatCountryName,
  getCountryName,
  resolveWorldFeatureCountry
} from "./iso-country-map";

export { countryFlag, formatCountryName, getCountryName };

export interface GeoRow {
  country: string;
  region?: string;
  city?: string;
  latitude?: number | null;
  longitude?: number | null;
  views: number;
  clicks: number;
  ctr?: number;
  audioPlays?: number;
  audioPlayRate?: number;
  appHandoffs?: number;
  handoffRate?: number;
  topPlatform?: string;
  topDsp?: string;
  avgIntentScore?: number;
  intentScore?: number;
}

export interface GeoExplorerPayload {
  countries: GeoRow[];
  regions: GeoRow[];
  cities: GeoRow[];
}

export interface GeoExplorerCallbacks {
  onSelectCountry: (country: string) => void;
  onSelectCity: (city: string, country: string) => void;
  onReset: () => void;
}

type MetricKey = "clicks" | "views" | "ctr" | "intent";
type GeoTab = "countries" | "regions" | "cities";
type SortCol = "name" | "views" | "clicks" | "ctr" | "audio" | "dsp" | "intent";

interface CompiledCountryFeature {
  alpha2: string;
  name: string;
  pathD: string;
  bounds: [[number, number], [number, number]];
  centroid: [number, number];
}

const SVG_W = 960;
const SVG_H = 500;
const MIN_ZOOM = 1;
const MAX_ZOOM = 8;

// Build Natural Earth projection & pre-compile all 177 country polygons once per page session
const projection = geoNaturalEarth1().fitExtent(
  [
    [12, 12],
    [SVG_W - 12, SVG_H - 12]
  ],
  { type: "Sphere" }
);
const pathGen = geoPath(projection);
const spherePathD = pathGen({ type: "Sphere" }) || "";
const graticulePathD = pathGen(geoGraticule10()) || "";

interface WorldFeature {
  type: "Feature";
  id?: string | number;
  properties?: { name?: string } | null;
  geometry: {
    type: string;
    coordinates: unknown;
  };
}

/**
 * Compute smart bounding box for zooming to a country.
 * For trans-antimeridian or far-flung overseas territories (US, Russia, France, Fiji, NZ),
 * use the largest polygon component so zoom focuses crisply on the main landmass.
 */
function smartFeatureBounds(feat: WorldFeature): [[number, number], [number, number]] {
  const geoObj = feat as unknown as Parameters<typeof pathGen>[0];
  const full = pathGen.bounds(geoObj);
  const dx = full[1][0] - full[0][0];
  if (dx <= SVG_W * 0.62 || feat.geometry.type !== "MultiPolygon") {
    return full;
  }

  const coordsList = feat.geometry.coordinates as number[][][][];
  let bestBounds = full;
  let bestArea = -1;
  for (const coords of coordsList) {
    const poly = {
      type: "Feature",
      properties: {},
      geometry: { type: "Polygon", coordinates: coords }
    } as unknown as Parameters<typeof pathGen>[0];
    const b = pathGen.bounds(poly);
    const w = b[1][0] - b[0][0];
    const h = b[1][1] - b[0][1];
    if (!Number.isFinite(w) || !Number.isFinite(h) || w > SVG_W * 0.65) continue;
    const area = pathGen.area(poly);
    if (area > bestArea) {
      bestArea = area;
      bestBounds = b;
    }
  }
  return bestBounds;
}

const WORLD_FEATURES: CompiledCountryFeature[] = (() => {
  const topo = worldAtlas as unknown as Parameters<typeof feature>[0];
  const countriesObj = (worldAtlas as unknown as { objects: { countries: Parameters<typeof feature>[1] } }).objects
    .countries;
  const fc = feature(topo, countriesObj) as unknown as { features: WorldFeature[] };
  const compiled: CompiledCountryFeature[] = [];
  for (const feat of fc.features) {
    const geoObj = feat as unknown as Parameters<typeof pathGen>[0];
    const d = pathGen(geoObj);
    if (!d) continue;
    const meta = resolveWorldFeatureCountry(feat.id, feat.properties?.name);
    const bounds = smartFeatureBounds(feat);
    const centroid = pathGen.centroid(geoObj);
    compiled.push({
      alpha2: meta.alpha2,
      name: meta.name,
      pathD: d,
      bounds,
      centroid: Number.isFinite(centroid[0]) && Number.isFinite(centroid[1]) ? centroid : [SVG_W / 2, SVG_H / 2]
    });
  }
  return compiled;
})();

const FEATURES_BY_ALPHA2 = new Map<string, CompiledCountryFeature[]>();
for (const cf of WORLD_FEATURES) {
  if (!cf.alpha2) continue;
  const list = FEATURES_BY_ALPHA2.get(cf.alpha2) ?? [];
  list.push(cf);
  FEATURES_BY_ALPHA2.set(cf.alpha2, list);
}

function esc(v: unknown): string {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function isLightTheme(): boolean {
  return document.documentElement.getAttribute("data-s2-theme") === "light";
}

/** Adobe Spectrum 2 sequential choropleth scale (blue -> indigo -> cyan), theme-aware */
function choroplethColor(t: number, light: boolean): string {
  const c = Math.max(0, Math.min(1, t));
  // Smooth 5-stop Spectrum 2 sequential ramp
  const stopsDark: Array<[number, number, number]> = [
    [35, 53, 108],  // deep S2 indigo-slate
    [47, 79, 184],  // mid S2 cobalt
    [59, 99, 251],  // S2 brand accent blue
    [64, 146, 255], // bright S2 sky blue
    [34, 184, 207]  // S2 viz cyan peak
  ];
  const stopsLight: Array<[number, number, number]> = [
    [194, 211, 255], // soft S2 periwinkle
    [126, 158, 255], // S2 sky indigo
    [68, 107, 251],  // S2 accent blue
    [39, 77, 234],   // rich S2 royal blue
    [14, 145, 168]   // crisp S2 teal-cyan peak
  ];
  const stops = light ? stopsLight : stopsDark;
  const scaled = c * (stops.length - 1);
  const idx = Math.min(stops.length - 2, Math.floor(scaled));
  const frac = scaled - idx;
  const a = stops[idx];
  const b = stops[idx + 1];
  const r = Math.round(a[0] + (b[0] - a[0]) * frac);
  const g = Math.round(a[1] + (b[1] - a[1]) * frac);
  const bl = Math.round(a[2] + (b[2] - a[2]) * frac);
  return `rgb(${r}, ${g}, ${bl})`;
}

export class S2GeoExplorerController {
  private root: HTMLElement;
  private mapCanvas: HTMLElement;
  private mapWrap: HTMLElement;
  private tooltip: HTMLElement;
  private tableBody: HTMLElement;
  private colName: HTMLElement;
  private crumbs: HTMLElement;
  private subtitle: HTMLElement;
  private jumpSelect: HTMLSelectElement | null;
  private zoomReadout: HTMLElement | null;
  private callbacks: GeoExplorerCallbacks;

  private data: GeoExplorerPayload = { countries: [], regions: [], cities: [] };
  private countryMap = new Map<string, GeoRow>();
  private activeTab: GeoTab = "countries";
  private metric: MetricKey = "clicks";
  private selectedCountry = "";
  private selectedCity = "";
  private sortCol: SortCol = "clicks";
  private sortDir: "asc" | "desc" = "desc";

  // SVG element references (mounted once, updated cleanly without re-creating 177 paths on every zoom!)
  private svgEl: SVGSVGElement | null = null;
  private viewportG: SVGGElement | null = null;
  private countriesG: SVGGElement | null = null;
  private pinsG: SVGGElement | null = null;
  private countryPathEls: Array<{ el: SVGPathElement; feat: CompiledCountryFeature }> = [];

  // Pan & Zoom state in SVG viewBox coordinates: transform = translate(tx, ty) scale(k)
  private tx = 0;
  private ty = 0;
  private k = 1;
  private animFrame = 0;
  private isDragging = false;
  private dragMoved = false;
  private dragStartX = 0;
  private dragStartY = 0;
  private dragStartTx = 0;
  private dragStartTy = 0;

  private themeObserver: MutationObserver | null = null;

  constructor(root: HTMLElement, callbacks: GeoExplorerCallbacks) {
    this.root = root;
    this.mapCanvas = root.querySelector("[data-geo-canvas], #s2GeoMapCanvas")!;
    this.mapWrap = root.querySelector("[data-geo-wrap], #s2GeoMapWrap")!;
    this.tooltip = root.querySelector("[data-geo-tooltip], #s2GeoTooltip")!;
    this.tableBody = root.querySelector("[data-geo-tbody], #s2GeoTableBody")!;
    this.colName = root.querySelector("[data-geo-colname], #s2GeoColName")!;
    this.crumbs = root.querySelector("[data-geo-crumbs], #s2GeoCrumbs")!;
    this.subtitle = root.querySelector("[data-geo-subtitle], #s2GeoSubtitle")!;
    this.jumpSelect = root.querySelector("[data-geo-jump]") as HTMLSelectElement | null;
    this.zoomReadout = root.querySelector<HTMLElement>("[data-geo-zoom-level]");
    this.callbacks = callbacks;

    this.mountBaseSvg();
    this.bindEvents();
    this.bindPanZoom();

    this.themeObserver = new MutationObserver(() => {
      this.applyChoroplethAndPins();
    });
    this.themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-s2-theme"]
    });
  }

  private mountBaseSvg() {
    const clipId = `s2SphereClip-${Math.random().toString(36).slice(2, 8)}`;
    const countriesMarkup = WORLD_FEATURES.map(
      (f, i) =>
        `<path class="geo-country" data-fidx="${i}" data-alpha2="${esc(f.alpha2)}" data-name="${esc(f.name)}" d="${f.pathD}" tabindex="${f.alpha2 ? "0" : "-1"}" role="button" aria-label="${esc(f.name)}" />`
    ).join("");

    this.mapCanvas.innerHTML = `<svg class="s2-world-svg" viewBox="0 0 ${SVG_W} ${SVG_H}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Interactive Natural Earth world choropleth map">
      <defs>
        <clipPath id="${clipId}">
          <path d="${spherePathD}" />
        </clipPath>
      </defs>
      <g class="geo-viewport" data-geo-viewport>
        <path class="geo-sphere" d="${spherePathD}" />
        <g clip-path="url(#${clipId})">
          <path class="geo-graticule-path" d="${graticulePathD}" />
        </g>
        <g class="geo-countries" data-geo-countries>${countriesMarkup}</g>
        <g class="geo-pins" data-geo-pins></g>
      </g>
    </svg>`;

    this.svgEl = this.mapCanvas.querySelector<SVGSVGElement>("svg.s2-world-svg");
    this.viewportG = this.mapCanvas.querySelector<SVGGElement>("[data-geo-viewport]");
    this.countriesG = this.mapCanvas.querySelector<SVGGElement>("[data-geo-countries]");
    this.pinsG = this.mapCanvas.querySelector<SVGGElement>("[data-geo-pins]");

    this.countryPathEls = [];
    this.countriesG?.querySelectorAll<SVGPathElement>("path.geo-country").forEach((el) => {
      const idx = Number(el.dataset.fidx);
      const feat = WORLD_FEATURES[idx];
      if (feat) this.countryPathEls.push({ el, feat });
    });

    this.bindCountryInteractions();
    this.applyTransform();
  }

  private bindCountryInteractions() {
    if (!this.countriesG) return;

    this.countriesG.addEventListener("mousemove", (ev) => {
      if (this.isDragging) return;
      const path = (ev.target as Element).closest<SVGPathElement>("path.geo-country");
      if (!path) return;
      const alpha2 = path.dataset.alpha2 ?? "";
      const name = path.dataset.name ?? "Unknown";
      this.showCountryTooltip(alpha2, name, ev.clientX, ev.clientY);
    });

    this.countriesG.addEventListener("mouseleave", () => {
      this.tooltip.hidden = true;
    });

    this.countriesG.addEventListener("focusin", (ev) => {
      const path = (ev.target as Element).closest<SVGPathElement>("path.geo-country");
      if (!path) return;
      const idx = Number(path.dataset.fidx);
      const feat = WORLD_FEATURES[idx];
      if (!feat) return;
      const [sx, sy] = this.svgPointToClient(feat.centroid[0], feat.centroid[1]);
      this.showCountryTooltip(feat.alpha2, feat.name, sx, sy);
    });

    this.countriesG.addEventListener("focusout", () => {
      this.tooltip.hidden = true;
    });

    const activateCountry = (alpha2: string) => {
      if (!alpha2) return;
      this.selectedCountry = alpha2;
      this.selectedCity = "";
      this.setTab("cities");
      this.zoomToCountry(alpha2);
      this.applyChoroplethAndPins();
      this.renderCrumbs();
      this.syncJumpSelect();
      this.callbacks.onSelectCountry(alpha2);
    };

    this.countriesG.addEventListener("click", (ev) => {
      if (this.dragMoved) return;
      const path = (ev.target as Element).closest<SVGPathElement>("path.geo-country");
      if (!path) return;
      const alpha2 = path.dataset.alpha2 ?? "";
      if (alpha2) activateCountry(alpha2);
    });

    this.countriesG.addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter" && ev.key !== " ") return;
      const path = (ev.target as Element).closest<SVGPathElement>("path.geo-country");
      if (!path) return;
      ev.preventDefault();
      const alpha2 = path.dataset.alpha2 ?? "";
      if (alpha2) activateCountry(alpha2);
    });
  }

  private bindEvents() {
    this.root.addEventListener("click", (event) => {
      const target = event.target as Element;

      const tabBtn = target.closest<HTMLButtonElement>("[data-geo-tab]");
      if (tabBtn) {
        const next = tabBtn.dataset.geoTab as GeoTab;
        this.setTab(next);
        return;
      }

      const metricBtn = target.closest<HTMLButtonElement>("[data-geo-metric]");
      if (metricBtn) {
        this.metric = (metricBtn.dataset.geoMetric as MetricKey) || "clicks";
        for (const s of this.root.querySelectorAll<HTMLButtonElement>("[data-geo-metric]")) {
          const active = s === metricBtn;
          s.classList.toggle("is-active", active);
          s.setAttribute("aria-pressed", String(active));
        }
        this.applyChoroplethAndPins();
        return;
      }

      if (target.closest("[data-geo-zoom-in]")) {
        this.zoomByFactor(1.6, SVG_W / 2, SVG_H / 2);
        return;
      }
      if (target.closest("[data-geo-zoom-out]")) {
        this.zoomByFactor(1 / 1.6, SVG_W / 2, SVG_H / 2);
        return;
      }
      if (target.closest("[data-geo-zoom-reset]")) {
        this.animateTo(0, 0, 1);
        if (this.selectedCountry || this.selectedCity) {
          this.selectedCountry = "";
          this.selectedCity = "";
          this.setTab("countries");
          this.syncJumpSelect();
          this.applyChoroplethAndPins();
          this.renderCrumbs();
          this.callbacks.onReset();
        }
        return;
      }

      if (target.closest("[data-geo-reset]")) {
        this.selectedCountry = "";
        this.selectedCity = "";
        this.setTab("countries");
        this.animateTo(0, 0, 1);
        this.syncJumpSelect();
        this.applyChoroplethAndPins();
        this.renderCrumbs();
        this.callbacks.onReset();
        return;
      }

      const crumbCountry = target.closest<HTMLButtonElement>("[data-crumb-country]");
      if (crumbCountry) {
        const code = crumbCountry.dataset.crumbCountry ?? "";
        this.selectedCity = "";
        this.selectedCountry = code;
        this.zoomToCountry(code);
        this.applyChoroplethAndPins();
        this.renderCrumbs();
        this.callbacks.onSelectCountry(code);
        return;
      }

      const sortTh = target.closest<HTMLElement>("[data-geo-sort]");
      if (sortTh) {
        const col = sortTh.dataset.geoSort as SortCol;
        if (this.sortCol === col) {
          this.sortDir = this.sortDir === "desc" ? "asc" : "desc";
        } else {
          this.sortCol = col;
          this.sortDir = col === "name" || col === "dsp" ? "asc" : "desc";
        }
        this.syncSortHeaders();
        this.renderTable();
        return;
      }

      const row = target.closest<HTMLElement>("[data-geo-row-kind]");
      if (row) {
        const kind = row.dataset.geoRowKind;
        const country = (row.dataset.country ?? "").toUpperCase();
        const city = row.dataset.city ?? "";
        if (kind === "country" && country) {
          this.selectedCountry = country;
          this.selectedCity = "";
          this.setTab("cities");
          this.zoomToCountry(country);
          this.syncJumpSelect();
          this.applyChoroplethAndPins();
          this.renderCrumbs();
          this.callbacks.onSelectCountry(country);
        } else if (kind === "city" && city) {
          this.selectedCity = city;
          if (country) {
            this.selectedCountry = country;
            this.zoomToCountry(country);
          }
          this.syncJumpSelect();
          this.applyChoroplethAndPins();
          this.renderCrumbs();
          this.callbacks.onSelectCity(city, country);
        }
      }
    });

    this.jumpSelect?.addEventListener("change", () => {
      const code = (this.jumpSelect?.value ?? "").toUpperCase();
      if (!code) {
        this.selectedCountry = "";
        this.selectedCity = "";
        this.setTab("countries");
        this.animateTo(0, 0, 1);
        this.applyChoroplethAndPins();
        this.renderCrumbs();
        this.callbacks.onReset();
        return;
      }
      this.selectedCountry = code;
      this.selectedCity = "";
      this.setTab("cities");
      this.zoomToCountry(code);
      this.applyChoroplethAndPins();
      this.renderCrumbs();
      this.callbacks.onSelectCountry(code);
    });
  }

  private bindPanZoom() {
    this.mapWrap.addEventListener(
      "wheel",
      (ev) => {
        if (!this.svgEl) return;
        ev.preventDefault();
        const pt = this.clientToSvgPoint(ev.clientX, ev.clientY);
        const factor = ev.deltaY < 0 ? 1.24 : 1 / 1.24;
        this.zoomImmediateByFactor(factor, pt[0], pt[1]);
      },
      { passive: false }
    );

    this.mapWrap.addEventListener("pointerdown", (ev) => {
      const target = ev.target as Element;
      if (target.closest(".s2-map-toolbar") || target.closest("select") || target.closest("button")) return;
      if (ev.button !== 0) return;
      this.cancelAnim();
      this.isDragging = true;
      this.dragMoved = false;
      this.dragStartX = ev.clientX;
      this.dragStartY = ev.clientY;
      this.dragStartTx = this.tx;
      this.dragStartTy = this.ty;
      this.mapWrap.classList.add("is-panning");
    });

    window.addEventListener("pointermove", (ev) => {
      if (!this.isDragging || !this.svgEl) return;
      const dxPx = ev.clientX - this.dragStartX;
      const dyPx = ev.clientY - this.dragStartY;
      if (Math.hypot(dxPx, dyPx) > 4) {
        this.dragMoved = true;
        this.tooltip.hidden = true;
      }
      if (!this.dragMoved) return;
      const rect = this.svgEl.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const scaleX = SVG_W / rect.width;
      const scaleY = SVG_H / rect.height;
      const clamped = this.clampTransform(
        this.dragStartTx + dxPx * scaleX,
        this.dragStartTy + dyPx * scaleY,
        this.k
      );
      this.tx = clamped.tx;
      this.ty = clamped.ty;
      this.applyTransform();
    });

    window.addEventListener("pointerup", () => {
      if (!this.isDragging) return;
      this.isDragging = false;
      this.mapWrap.classList.remove("is-panning");
      if (this.dragMoved) {
        window.setTimeout(() => {
          this.dragMoved = false;
        }, 0);
      }
    });
  }

  private clientToSvgPoint(clientX: number, clientY: number): [number, number] {
    if (!this.svgEl) return [SVG_W / 2, SVG_H / 2];
    const rect = this.svgEl.getBoundingClientRect();
    const x = ((clientX - rect.left) / Math.max(1, rect.width)) * SVG_W;
    const y = ((clientY - rect.top) / Math.max(1, rect.height)) * SVG_H;
    return [x, y];
  }

  private svgPointToClient(svgX: number, svgY: number): [number, number] {
    if (!this.svgEl) return [0, 0];
    const rect = this.svgEl.getBoundingClientRect();
    const px = this.tx + svgX * this.k;
    const py = this.ty + svgY * this.k;
    return [rect.left + (px / SVG_W) * rect.width, rect.top + (py / SVG_H) * rect.height];
  }

  private clampTransform(tx: number, ty: number, k: number): { tx: number; ty: number; k: number } {
    const clampedK = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, k));
    if (clampedK <= 1.001) {
      return { tx: 0, ty: 0, k: 1 };
    }
    const minTx = SVG_W - SVG_W * clampedK;
    const minTy = SVG_H - SVG_H * clampedK;
    return {
      tx: Math.max(minTx, Math.min(0, tx)),
      ty: Math.max(minTy, Math.min(0, ty)),
      k: clampedK
    };
  }

  private zoomImmediateByFactor(factor: number, cx: number, cy: number) {
    this.cancelAnim();
    const nextK = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, this.k * factor));
    const ratio = nextK / this.k;
    const nextTx = cx - (cx - this.tx) * ratio;
    const nextTy = cy - (cy - this.ty) * ratio;
    const clamped = this.clampTransform(nextTx, nextTy, nextK);
    this.tx = clamped.tx;
    this.ty = clamped.ty;
    this.k = clamped.k;
    this.applyTransform();
  }

  private zoomByFactor(factor: number, cx: number, cy: number) {
    const nextK = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, this.k * factor));
    const ratio = nextK / this.k;
    const nextTx = cx - (cx - this.tx) * ratio;
    const nextTy = cy - (cy - this.ty) * ratio;
    this.animateTo(nextTx, nextTy, nextK);
  }

  public zoomToCountry(alpha2: string) {
    const code = alpha2.trim().toUpperCase();
    const feats = FEATURES_BY_ALPHA2.get(code);
    if (feats && feats.length > 0) {
      // Combine bounds of matching polygon(s)
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      for (const f of feats) {
        x0 = Math.min(x0, f.bounds[0][0]);
        y0 = Math.min(y0, f.bounds[0][1]);
        x1 = Math.max(x1, f.bounds[1][0]);
        y1 = Math.max(y1, f.bounds[1][1]);
      }
      const dx = Math.max(18, x1 - x0);
      const dy = Math.max(18, y1 - y0);
      const cx = (x0 + x1) / 2;
      const cy = (y0 + y1) / 2;
      const targetK = Math.max(1.6, Math.min(6.2, 0.72 / Math.max(dx / SVG_W, dy / SVG_H)));
      const targetTx = SVG_W / 2 - targetK * cx;
      const targetTy = SVG_H / 2 - targetK * cy;
      this.animateTo(targetTx, targetTy, targetK);
      return;
    }

    const micro = MICROSTATE_COORDS[code];
    if (micro) {
      const pt = projection([micro.lon, micro.lat]);
      if (pt) {
        const targetK = 5.5;
        this.animateTo(SVG_W / 2 - targetK * pt[0], SVG_H / 2 - targetK * pt[1], targetK);
      }
    }
  }

  private cancelAnim() {
    if (this.animFrame) {
      cancelAnimationFrame(this.animFrame);
      this.animFrame = 0;
    }
  }

  private animateTo(targetTx: number, targetTy: number, targetK: number, durationMs = 360) {
    this.cancelAnim();
    const end = this.clampTransform(targetTx, targetTy, targetK);
    const startTx = this.tx;
    const startTy = this.ty;
    const startK = this.k;
    const t0 = performance.now();

    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / durationMs);
      const ease = 1 - Math.pow(1 - p, 3);
      this.tx = startTx + (end.tx - startTx) * ease;
      this.ty = startTy + (end.ty - startTy) * ease;
      this.k = startK + (end.k - startK) * ease;
      this.applyTransform();
      if (p < 1) {
        this.animFrame = requestAnimationFrame(step);
      } else {
        this.animFrame = 0;
      }
    };
    this.animFrame = requestAnimationFrame(step);
  }

  private applyTransform() {
    if (!this.viewportG) return;
    this.viewportG.setAttribute(
      "transform",
      `translate(${this.tx.toFixed(2)}, ${this.ty.toFixed(2)}) scale(${this.k.toFixed(4)})`
    );

    // Keep country borders and city pins razor-sharp at any zoom level via CSS custom properties
    const invSqrtK = 1 / Math.sqrt(this.k);
    const invBorderK = 1 / Math.pow(this.k, 0.72);
    this.mapCanvas.style.setProperty("--geo-pin-scale", invSqrtK.toFixed(4));
    this.mapCanvas.style.setProperty("--geo-border-scale", invBorderK.toFixed(4));

    if (this.zoomReadout) {
      this.zoomReadout.textContent = `${this.k.toFixed(1)}×`;
    }
  }

  public setSelection(country: string, city: string) {
    const nextCountry = country.trim().toUpperCase();
    const changedCountry = nextCountry !== this.selectedCountry;
    this.selectedCountry = nextCountry;
    this.selectedCity = city;
    if (nextCountry && this.activeTab === "countries") {
      this.activeTab = "cities";
      this.syncTabButtons();
    }
    if (changedCountry) {
      if (nextCountry) this.zoomToCountry(nextCountry);
      else this.animateTo(0, 0, 1);
    }
    this.syncJumpSelect();
    this.renderCrumbs();
    this.applyChoroplethAndPins();
  }

  public update(payload: GeoExplorerPayload, selectedCountry = "", selectedCity = "") {
    this.data = {
      countries: payload.countries ?? [],
      regions: payload.regions ?? [],
      cities: payload.cities ?? []
    };
    this.countryMap.clear();
    for (const row of this.data.countries) {
      const code = (row.country || "").trim().toUpperCase();
      if (code) this.countryMap.set(code, row);
    }

    const nextCountry = selectedCountry.trim().toUpperCase();
    const changedCountry = nextCountry !== this.selectedCountry;
    this.selectedCountry = nextCountry;
    this.selectedCity = selectedCity;

    if (nextCountry && this.activeTab === "countries") {
      this.activeTab = "cities";
      this.syncTabButtons();
    }

    if (changedCountry) {
      if (nextCountry) this.zoomToCountry(nextCountry);
      else this.animateTo(0, 0, 1);
    }

    this.populateJumpSelect();
    this.renderCrumbs();
    this.applyChoroplethAndPins();
    this.renderTable();
  }

  private populateJumpSelect() {
    if (!this.jumpSelect) return;
    const activeCodes = [...this.data.countries]
      .filter((c) => c.country)
      .sort((a, b) => this.metricValue(b) - this.metricValue(a));
    const activeSet = new Set(activeCodes.map((c) => c.country.toUpperCase()));

    const allWorld = Object.entries(ALPHA2_TO_COUNTRY_NAME)
      .filter(([code]) => !activeSet.has(code) && code !== "AQ")
      .sort((a, b) => a[1].localeCompare(b[1]));

    let html = '<option value="">Jump to country (World)</option>';
    if (activeCodes.length > 0) {
      html += '<optgroup label="Active Markets">';
      for (const row of activeCodes) {
        const code = row.country.toUpperCase();
        const label = `${countryFlag(code)} ${getCountryName(code)} (${row.clicks.toLocaleString()} taps)`;
        html += `<option value="${esc(code)}">${esc(label)}</option>`;
      }
      html += "</optgroup>";
    }
    html += '<optgroup label="All Countries">';
    for (const [code, name] of allWorld) {
      html += `<option value="${esc(code)}">${esc(`${countryFlag(code)} ${name}`)}</option>`;
    }
    html += "</optgroup>";

    this.jumpSelect.innerHTML = html;
    this.syncJumpSelect();
  }

  private syncJumpSelect() {
    if (!this.jumpSelect) return;
    this.jumpSelect.value = this.selectedCountry || "";
  }

  private setTab(next: GeoTab) {
    this.activeTab = next;
    this.syncTabButtons();
    this.renderTable();
  }

  private syncTabButtons() {
    for (const btn of this.root.querySelectorAll<HTMLButtonElement>("[data-geo-tab]")) {
      const active = btn.dataset.geoTab === this.activeTab;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", String(active));
    }
  }

  private syncSortHeaders() {
    for (const th of this.root.querySelectorAll<HTMLElement>("[data-geo-sort]")) {
      const col = th.dataset.geoSort as SortCol;
      th.classList.toggle("is-sorted", col === this.sortCol);
      th.dataset.sortDir = col === this.sortCol ? this.sortDir : "";
      th.setAttribute(
        "aria-sort",
        col === this.sortCol ? (this.sortDir === "asc" ? "ascending" : "descending") : "none"
      );
    }
  }

  private renderCrumbs() {
    const parts: string[] = [
      `<button type="button" class="s2-crumb ${!this.selectedCountry ? "is-active" : ""}" data-geo-reset>🌐 World</button>`
    ];
    if (this.selectedCountry) {
      parts.push('<span class="s2-crumb-sep">/</span>');
      parts.push(
        `<button type="button" class="s2-crumb ${!this.selectedCity ? "is-active" : ""}" data-crumb-country="${esc(this.selectedCountry)}">${esc(countryFlag(this.selectedCountry))} ${esc(getCountryName(this.selectedCountry))}</button>`
      );
    }
    if (this.selectedCity) {
      parts.push('<span class="s2-crumb-sep">/</span>');
      parts.push(`<span class="s2-crumb is-active">${esc(this.selectedCity)}</span>`);
    }
    this.crumbs.innerHTML = parts.join("");
    this.subtitle.textContent = this.selectedCity
      ? `Filtered to ${this.selectedCity}, ${getCountryName(this.selectedCountry)} — click World to zoom back out.`
      : this.selectedCountry
        ? `Zoomed into ${countryFlag(this.selectedCountry)} ${getCountryName(this.selectedCountry)} — click any city pin or row to drill down.`
        : "Natural Earth 110m choropleth · Scroll to zoom, drag to pan, or click any country to drill into cities.";
  }

  private metricValue(row: GeoRow): number {
    if (this.metric === "views") return row.views ?? 0;
    if (this.metric === "ctr") return row.views > 0 ? (row.clicks / row.views) * 100 : (row.ctr ?? 0) * 100;
    if (this.metric === "intent") return row.avgIntentScore ?? row.intentScore ?? 0;
    return row.clicks ?? 0;
  }

  private applyChoroplethAndPins() {
    const light = isLightTheme();
    const activeCountryValues = this.data.countries.map((c) => this.metricValue(c)).filter((v) => v > 0);
    const maxCountryVal = Math.max(1, ...activeCountryValues);

    // 1. Shade all 177 real Natural Earth country polygons
    for (const { el, feat } of this.countryPathEls) {
      const row = feat.alpha2 ? this.countryMap.get(feat.alpha2) : undefined;
      const val = row ? this.metricValue(row) : 0;
      const isSelected = Boolean(this.selectedCountry && feat.alpha2 === this.selectedCountry);
      const hasTraffic = Boolean(row && (row.views > 0 || row.clicks > 0));

      el.classList.toggle("has-traffic", hasTraffic);
      el.classList.toggle("is-selected", isSelected);

      if (hasTraffic) {
        // Blended sqrt/linear scale so secondary markets remain clearly differentiated from #1 market
        const rawRatio = Math.max(0, Math.min(1, val / maxCountryVal));
        const visualT = this.metric === "ctr" || this.metric === "intent"
          ? rawRatio
          : Math.pow(rawRatio, 0.55);
        el.style.fill = choroplethColor(Math.max(0.08, visualT), light);
      } else {
        el.style.fill = "";
      }

      // Bring selected country border to front so its highlight ring is never occluded
      if (isSelected && el.parentNode) {
        el.parentNode.appendChild(el);
      }
    }

    // 2. Render exact projected real city pins + active micro-state dots
    if (!this.pinsG) return;
    const cityRows = this.data.cities.filter(
      (c) => typeof c.latitude === "number" && typeof c.longitude === "number" && Number.isFinite(c.latitude) && Number.isFinite(c.longitude)
    );

    const visibleCities = this.selectedCountry
      ? cityRows.filter((c) => (c.country || "").toUpperCase() === this.selectedCountry)
      : cityRows.slice(0, 48);

    const plottedPins: Array<{
      kind: "city" | "microstate";
      row: GeoRow;
      x: number;
      y: number;
      value: number;
      label: string;
    }> = [];

    for (const city of visibleCities) {
      const pt = projection([city.longitude!, city.latitude!]);
      if (!pt || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) continue;
      plottedPins.push({
        kind: "city",
        row: city,
        x: pt[0],
        y: pt[1],
        value: this.metricValue(city),
        label: city.city || "Unknown"
      });
    }

    // Also plot active micro-states (SG, HK, MT, etc.) that don't have 110m polygons
    for (const row of this.data.countries) {
      const code = (row.country || "").toUpperCase();
      if (FEATURES_BY_ALPHA2.has(code)) continue;
      const micro = MICROSTATE_COORDS[code];
      if (!micro) continue;
      if (this.selectedCountry && this.selectedCountry !== code) continue;
      const pt = projection([micro.lon, micro.lat]);
      if (!pt) continue;
      plottedPins.push({
        kind: "microstate",
        row,
        x: pt[0],
        y: pt[1],
        value: this.metricValue(row),
        label: micro.name
      });
    }

    const maxPinVal = Math.max(1, ...plottedPins.map((p) => p.value));
    const showCityLabels = Boolean(this.selectedCountry);

    this.pinsG.innerHTML = plottedPins
      .map((pin, idx) => {
        const ratio = Math.max(0, Math.min(1, pin.value / maxPinVal));
        const r = pin.kind === "microstate" ? 4.2 + ratio * 3.8 : 2.8 + ratio * 5.2;
        const isSelected =
          (pin.kind === "city" && this.selectedCity && this.selectedCity === pin.row.city) ||
          (pin.kind === "microstate" && this.selectedCountry === pin.row.country.toUpperCase());
        const fill = isSelected ? "#fcc419" : light ? "#0e91a8" : "#22b8cf";
        const labelHtml =
          showCityLabels && idx < 18
            ? `<text class="geo-pin-label" x="${(r + 4.5).toFixed(1)}" y="3.5">${esc(pin.label)}</text>`
            : "";
        return `<g class="geo-pin ${isSelected ? "is-selected" : ""}" data-pin-idx="${idx}" transform="translate(${pin.x.toFixed(2)}, ${pin.y.toFixed(2)})" tabindex="0" role="button" aria-label="${esc(pin.label)}">
          <g class="geo-pin-scaled">
            <circle class="geo-pin-halo" cx="0" cy="0" r="${(r + 3.5).toFixed(1)}" fill="${fill}" fill-opacity="0.22" />
            <circle class="geo-pin-dot" cx="0" cy="0" r="${r.toFixed(1)}" fill="${fill}" stroke="${isSelected ? "#ffffff" : "var(--s2-bg-inset)"}" stroke-width="1.35" />
            ${labelHtml}
          </g>
        </g>`;
      })
      .join("");

    // Bind pin hover & click
    this.pinsG.querySelectorAll<SVGGElement>(".geo-pin").forEach((node) => {
      const idx = Number(node.dataset.pinIdx);
      const pin = plottedPins[idx];
      if (!pin) return;

      const showTip = (ev: MouseEvent | FocusEvent) => {
        const cx = ev instanceof MouseEvent ? ev.clientX : this.svgPointToClient(pin.x, pin.y)[0];
        const cy = ev instanceof MouseEvent ? ev.clientY : this.svgPointToClient(pin.x, pin.y)[1];
        const code = (pin.row.country || "").toUpperCase();
        const title =
          pin.kind === "city"
            ? `${countryFlag(code)} ${pin.row.city || "Unknown"}${pin.row.region ? `, ${pin.row.region}` : ""}${code ? ` · ${code}` : ""}`
            : `${countryFlag(code)} ${getCountryName(code)}`;
        this.showRowTooltip(title, pin.row, cx, cy);
      };

      node.addEventListener("mouseenter", showTip);
      node.addEventListener("mousemove", showTip);
      node.addEventListener("focus", showTip);
      node.addEventListener("mouseleave", () => {
        this.tooltip.hidden = true;
      });
      node.addEventListener("blur", () => {
        this.tooltip.hidden = true;
      });
      node.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (this.dragMoved) return;
        const code = (pin.row.country || "").toUpperCase();
        if (pin.kind === "city" && pin.row.city) {
          this.selectedCity = pin.row.city;
          if (code) this.selectedCountry = code;
          this.applyChoroplethAndPins();
          this.renderCrumbs();
          this.callbacks.onSelectCity(pin.row.city, code);
        } else if (code) {
          this.selectedCountry = code;
          this.selectedCity = "";
          this.setTab("cities");
          this.zoomToCountry(code);
          this.syncJumpSelect();
          this.applyChoroplethAndPins();
          this.renderCrumbs();
          this.callbacks.onSelectCountry(code);
        }
      });
    });
  }

  private showCountryTooltip(alpha2: string, fallbackName: string, clientX: number, clientY: number) {
    const code = alpha2.toUpperCase();
    const row = code ? this.countryMap.get(code) : undefined;
    const title = code ? `${countryFlag(code)} ${getCountryName(code)} (${code})` : fallbackName;

    if (!row || (row.views === 0 && row.clicks === 0)) {
      this.tooltip.innerHTML = `
        <div class="s2-tip-title">${esc(title)}</div>
        <div class="s2-tip-empty">No traffic recorded in active window${code ? " · Click to inspect" : ""}</div>`;
      this.positionTooltip(clientX, clientY);
      return;
    }
    this.showRowTooltip(title, row, clientX, clientY);
  }

  private showRowTooltip(title: string, r: GeoRow, clientX: number, clientY: number) {
    const ctr = r.views > 0 ? ((r.clicks / r.views) * 100).toFixed(1) : ((r.ctr ?? 0) * 100).toFixed(1);
    const audioPct =
      r.audioPlayRate !== undefined
        ? `${(r.audioPlayRate * 100).toFixed(0)}%`
        : r.views > 0 && r.audioPlays !== undefined
          ? `${((r.audioPlays / r.views) * 100).toFixed(0)}%`
          : "—";
    const handoffPct =
      r.handoffRate !== undefined
        ? `${(r.handoffRate * 100).toFixed(0)}%`
        : r.clicks > 0 && r.appHandoffs !== undefined
          ? `${((r.appHandoffs / r.clicks) * 100).toFixed(0)}%`
          : "—";
    const dsp = r.topPlatform || r.topDsp || "—";
    const intent = r.avgIntentScore ?? r.intentScore;

    this.tooltip.innerHTML = `
      <div class="s2-tip-title">${esc(title)}</div>
      <dl class="chart-tooltip-stats">
        <dt>Verified views</dt><dd>${r.views.toLocaleString()}</dd>
        <dt>Qualified taps</dt><dd style="color:var(--s2-positive)">${r.clicks.toLocaleString()}</dd>
        <dt>CTR</dt><dd>${ctr}%</dd>
        <dt>Audio play %</dt><dd>${audioPct}</dd>
        <dt>App handoff %</dt><dd>${handoffPct}</dd>
        <dt>Top DSP</dt><dd style="text-transform:capitalize">${esc(dsp)}</dd>
        <dt>Avg intent</dt><dd>${intent !== undefined ? `${Math.round(intent)}/100` : "—"}</dd>
      </dl>`;
    this.positionTooltip(clientX, clientY);
  }

  private positionTooltip(clientX: number, clientY: number) {
    this.tooltip.hidden = false;
    const rect = this.mapWrap.getBoundingClientRect();
    let left = clientX - rect.left + 14;
    let top = clientY - rect.top - 16;
    const maxLeft = Math.max(8, rect.width - this.tooltip.offsetWidth - 10);
    const maxTop = Math.max(8, rect.height - this.tooltip.offsetHeight - 10);
    if (left > maxLeft) left = Math.max(8, clientX - rect.left - this.tooltip.offsetWidth - 14);
    this.tooltip.style.left = `${Math.max(8, Math.min(maxLeft, left))}px`;
    this.tooltip.style.top = `${Math.max(8, Math.min(maxTop, top))}px`;
  }

  private rowLabel(row: GeoRow): string {
    const code = (row.country || "").toUpperCase();
    if (this.activeTab === "countries") {
      return `${countryFlag(code)} ${getCountryName(code)}${code ? ` (${code})` : ""}`;
    }
    if (this.activeTab === "regions") {
      return `${row.region || "Unknown"}${code ? `, ${code}` : ""}`;
    }
    return `${row.city || "Unknown"}${row.region ? `, ${row.region}` : ""}${code ? ` (${code})` : ""}`;
  }

  private rowAudioRatio(row: GeoRow): number {
    if (row.audioPlayRate !== undefined) return row.audioPlayRate;
    if (row.views > 0 && row.audioPlays !== undefined) return row.audioPlays / row.views;
    return -1;
  }

  private renderTable() {
    const rawList =
      this.activeTab === "countries"
        ? this.data.countries
        : this.activeTab === "regions"
          ? this.data.regions
          : this.data.cities;

    this.colName.textContent =
      this.activeTab === "countries" ? "Country" : this.activeTab === "regions" ? "Region" : "City";

    if (!rawList || rawList.length === 0) {
      this.tableBody.innerHTML = `<tr><td colspan="7" class="muted">No ${this.activeTab} recorded for the active filter.</td></tr>`;
      return;
    }

    const dir = this.sortDir === "asc" ? 1 : -1;
    const sorted = [...rawList].sort((a, b) => {
      if (this.sortCol === "name") return this.rowLabel(a).localeCompare(this.rowLabel(b)) * dir;
      if (this.sortCol === "dsp") {
        return String(a.topPlatform || a.topDsp || "").localeCompare(String(b.topPlatform || b.topDsp || "")) * dir;
      }
      if (this.sortCol === "views") return ((a.views ?? 0) - (b.views ?? 0)) * dir;
      if (this.sortCol === "clicks") return ((a.clicks ?? 0) - (b.clicks ?? 0)) * dir;
      if (this.sortCol === "ctr") {
        const ca = a.views > 0 ? a.clicks / a.views : (a.ctr ?? 0);
        const cb = b.views > 0 ? b.clicks / b.views : (b.ctr ?? 0);
        return (ca - cb) * dir;
      }
      if (this.sortCol === "audio") return (this.rowAudioRatio(a) - this.rowAudioRatio(b)) * dir;
      if (this.sortCol === "intent") {
        const ia = a.avgIntentScore ?? a.intentScore ?? -1;
        const ib = b.avgIntentScore ?? b.intentScore ?? -1;
        return (ia - ib) * dir;
      }
      return 0;
    });

    this.tableBody.innerHTML = sorted
      .slice(0, 50)
      .map((row) => {
        const code = (row.country || "").toUpperCase();
        const label = this.rowLabel(row);
        const ctr = row.views > 0 ? `${((row.clicks / row.views) * 100).toFixed(1)}%` : "—";
        const audioRatio = this.rowAudioRatio(row);
        const audioPct = audioRatio >= 0 ? `${(audioRatio * 100).toFixed(0)}%` : "—";
        const dsp = row.topPlatform || row.topDsp || "—";
        const intent = row.avgIntentScore ?? row.intentScore;
        const clickable = this.activeTab === "countries" || this.activeTab === "cities";
        const selected =
          (this.activeTab === "countries" && this.selectedCountry === code) ||
          (this.activeTab === "cities" && this.selectedCity === row.city);

        return `<tr class="${clickable ? "is-clickable" : ""} ${selected ? "is-selected" : ""}"
          ${clickable ? `data-geo-row-kind="${this.activeTab === "countries" ? "country" : "city"}"` : ""}
          data-country="${esc(code)}"
          data-city="${esc(row.city ?? "")}">
          <td><strong>${esc(label)}</strong></td>
          <td class="num">${row.views.toLocaleString()}</td>
          <td class="num" style="color:var(--s2-positive);font-weight:650">${row.clicks.toLocaleString()}</td>
          <td class="num">${ctr}</td>
          <td class="num">${audioPct}</td>
          <td style="text-transform:capitalize">${esc(dsp)}</td>
          <td class="num">${intent !== undefined ? Math.round(intent) : "—"}</td>
        </tr>`;
      })
      .join("");
  }
}

export function createGeoExplorer(
  root: HTMLElement,
  callbacks: GeoExplorerCallbacks
): S2GeoExplorerController {
  return new S2GeoExplorerController(root, callbacks);
}

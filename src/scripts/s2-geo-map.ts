// Self-contained Adobe Spectrum 2 interactive world map & Country -> Region -> City explorer.
// Zero external CDN tiles: compact equirectangular world silhouettes + exact Cloudflare lat/lon bubbles.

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

const COUNTRY_CENTROIDS: Record<string, [number, number]> = {
  US: [39.8, -98.5], CA: [56.1, -106.3], MX: [23.6, -102.5], BR: [-14.2, -51.9],
  AR: [-38.4, -63.6], CO: [4.6, -74.3], CL: [-35.7, -71.5], PE: [-9.2, -75.0],
  GB: [54.0, -2.5], IE: [53.4, -8.2], FR: [46.6, 2.2], DE: [51.2, 10.4],
  ES: [40.4, -3.7], PT: [39.4, -8.2], IT: [42.5, 12.6], NL: [52.1, 5.3],
  BE: [50.5, 4.5], CH: [46.8, 8.2], AT: [47.5, 14.5], PL: [51.9, 19.1],
  SE: [60.1, 18.6], NO: [60.5, 8.5], DK: [56.2, 9.5], FI: [61.9, 25.7],
  CZ: [49.8, 15.5], HU: [47.2, 19.5], RO: [45.9, 25.0], GR: [39.1, 21.8],
  UA: [48.4, 31.2], TR: [38.9, 35.2], RU: [61.5, 105.3], IS: [64.9, -19.0],
  JP: [36.2, 138.2], KR: [35.9, 127.8], CN: [35.9, 104.2], TW: [23.7, 121.0],
  HK: [22.3, 114.2], SG: [1.35, 103.8], MY: [4.2, 101.9], ID: [-0.8, 113.9],
  PH: [12.9, 121.8], TH: [15.9, 100.9], VN: [14.1, 108.3], IN: [20.6, 78.9],
  PK: [30.4, 69.3], AU: [-25.3, 133.8], NZ: [-40.9, 174.9], ZA: [-30.6, 22.9],
  NG: [9.1, 8.7], KE: [-0.0, 37.9], EG: [26.8, 30.8], AE: [23.4, 53.8],
  SA: [23.9, 45.1], IL: [31.0, 34.9], PR: [18.2, -66.6], CR: [9.7, -83.8],
  UY: [-32.5, -55.8], EC: [-1.8, -78.2], VE: [6.4, -66.6], DO: [18.7, -70.2],
  SK: [48.7, 19.7], HR: [45.1, 15.2], BG: [42.7, 25.5], RS: [44.0, 21.0],
  LT: [55.2, 23.9], LV: [56.9, 24.6], EE: [58.6, 25.0]
};

const COUNTRY_NAMES: Record<string, string> = {
  US: "United States", GB: "United Kingdom", CA: "Canada", DE: "Germany",
  FR: "France", BR: "Brazil", MX: "Mexico", AU: "Australia", JP: "Japan",
  KR: "South Korea", NL: "Netherlands", SE: "Sweden", ES: "Spain", IT: "Italy",
  PL: "Poland", IN: "India", ID: "Indonesia", PH: "Philippines", AR: "Argentina",
  CO: "Colombia", CL: "Chile", NO: "Norway", DK: "Denmark", FI: "Finland",
  BE: "Belgium", CH: "Switzerland", AT: "Austria", IE: "Ireland", NZ: "New Zealand",
  PT: "Portugal", TR: "Turkey", ZA: "South Africa", SG: "Singapore", MY: "Malaysia",
  TW: "Taiwan", HK: "Hong Kong", TH: "Thailand", VN: "Vietnam", UA: "Ukraine",
  CZ: "Czechia", HU: "Hungary", RO: "Romania", GR: "Greece", IL: "Israel",
  AE: "UAE", SA: "Saudi Arabia", EG: "Egypt", NG: "Nigeria", KE: "Kenya",
  PE: "Peru", PR: "Puerto Rico"
};

// Lightweight stylized world land silhouettes in equirectangular 960x460 space
const WORLD_LAND_PATHS = [
  // North & Central America
  "M58,86 L124,62 L182,58 L235,66 L262,88 L280,115 L254,148 L228,166 L204,174 L182,196 L195,214 L218,225 L234,242 L222,250 L195,235 L168,205 L146,184 L125,152 L116,120 L74,112 Z",
  // Greenland
  "M322,34 L374,26 L402,48 L382,82 L346,84 L322,60 Z",
  // South America
  "M240,248 L274,248 L314,274 L334,306 L316,352 L288,392 L268,424 L254,418 L248,370 L236,320 L226,276 Z",
  // Europe
  "M446,72 L486,58 L528,64 L548,88 L556,126 L532,148 L508,150 L492,138 L474,144 L452,144 L438,128 L442,102 Z",
  // UK & Ireland
  "M432,96 L446,92 L450,114 L434,118 Z",
  // Africa
  "M434,162 L492,158 L538,170 L574,196 L590,234 L574,282 L552,334 L520,362 L494,352 L480,308 L468,266 L432,248 L414,210 Z",
  // Madagascar
  "M586,298 L598,296 L594,328 L582,324 Z",
  // Asia
  "M548,66 L640,52 L738,58 L826,74 L852,96 L828,124 L792,146 L780,180 L748,208 L722,226 L696,214 L672,228 L652,196 L622,208 L592,188 L560,164 L548,126 Z",
  // Japan
  "M828,126 L844,120 L848,144 L832,158 L822,152 Z",
  // Indonesia / SE Asia islands
  "M732,246 L776,248 L806,262 L796,274 L748,264 Z",
  // Australia
  "M760,296 L820,288 L866,312 L868,358 L836,384 L782,374 L754,344 Z",
  // New Zealand
  "M896,368 L912,360 L916,388 L898,398 Z"
];

export function formatCountryName(code: string): string {
  const up = code.toUpperCase();
  return COUNTRY_NAMES[up] ? `${COUNTRY_NAMES[up]} (${up})` : up || "Unknown";
}

function project(lat: number, lon: number): [number, number] {
  const clampedLat = Math.max(-80, Math.min(82, lat));
  const clampedLon = Math.max(-180, Math.min(180, lon));
  const x = ((clampedLon + 180) / 360) * 960;
  const y = ((90 - clampedLat) / 180) * 460;
  return [Number(x.toFixed(1)), Number(y.toFixed(1))];
}

function intensityColor(t: number): string {
  const c = Math.max(0, Math.min(1, t));
  if (c < 0.33) return "#3650a8";
  if (c < 0.66) return "#3b63fb";
  if (c < 0.88) return "#4b8eff";
  return "#22b8cf";
}

function esc(v: unknown): string {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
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
  private callbacks: GeoExplorerCallbacks;

  private data: GeoExplorerPayload = { countries: [], regions: [], cities: [] };
  private activeTab: "countries" | "regions" | "cities" = "countries";
  private metric: "clicks" | "views" | "ctr" = "clicks";
  private selectedCountry = "";
  private selectedCity = "";

  constructor(root: HTMLElement, callbacks: GeoExplorerCallbacks) {
    this.root = root;
    this.mapCanvas = root.querySelector("#s2GeoMapCanvas")!;
    this.mapWrap = root.querySelector("#s2GeoMapWrap")!;
    this.tooltip = root.querySelector("#s2GeoTooltip")!;
    this.tableBody = root.querySelector("#s2GeoTableBody")!;
    this.colName = root.querySelector("#s2GeoColName")!;
    this.crumbs = root.querySelector("#s2GeoCrumbs")!;
    this.subtitle = root.querySelector("#s2GeoSubtitle")!;
    this.callbacks = callbacks;
    this.bindEvents();
  }

  private bindEvents() {
    this.root.addEventListener("click", (event) => {
      const target = event.target as Element;

      const tabBtn = target.closest<HTMLButtonElement>("[data-geo-tab]");
      if (tabBtn) {
        const next = tabBtn.dataset.geoTab as "countries" | "regions" | "cities";
        this.setTab(next);
        return;
      }

      const metricBtn = target.closest<HTMLButtonElement>("[data-geo-metric]");
      if (metricBtn) {
        this.metric = (metricBtn.dataset.geoMetric as "clicks" | "views" | "ctr") || "clicks";
        for (const s of this.root.querySelectorAll<HTMLButtonElement>("[data-geo-metric]")) {
          const active = s === metricBtn;
          s.classList.toggle("is-active", active);
          s.setAttribute("aria-pressed", String(active));
        }
        this.renderMap();
        return;
      }

      if (target.closest("[data-geo-reset]")) {
        this.selectedCountry = "";
        this.selectedCity = "";
        this.setTab("countries");
        this.callbacks.onReset();
        return;
      }

      const crumbCountry = target.closest<HTMLButtonElement>("[data-crumb-country]");
      if (crumbCountry) {
        const code = crumbCountry.dataset.crumbCountry ?? "";
        this.selectedCity = "";
        this.selectedCountry = code;
        this.callbacks.onSelectCountry(code);
        return;
      }

      const row = target.closest<HTMLElement>("[data-geo-row-kind]");
      if (row) {
        const kind = row.dataset.geoRowKind;
        const country = row.dataset.country ?? "";
        const city = row.dataset.city ?? "";
        if (kind === "country" && country) {
          this.selectedCountry = country;
          this.selectedCity = "";
          this.setTab("cities");
          this.callbacks.onSelectCountry(country);
        } else if (kind === "city" && city) {
          this.selectedCity = city;
          if (country) this.selectedCountry = country;
          this.callbacks.onSelectCity(city, country);
        }
      }
    });
  }

  public setSelection(country: string, city: string) {
    this.selectedCountry = country;
    this.selectedCity = city;
    if (country && this.activeTab === "countries") {
      this.activeTab = "cities";
      this.syncTabButtons();
    }
    this.renderCrumbs();
  }

  public update(payload: GeoExplorerPayload, selectedCountry = "", selectedCity = "") {
    this.data = {
      countries: payload.countries ?? [],
      regions: payload.regions ?? [],
      cities: payload.cities ?? []
    };
    this.selectedCountry = selectedCountry;
    this.selectedCity = selectedCity;
    if (selectedCountry && this.activeTab === "countries") {
      this.activeTab = "cities";
      this.syncTabButtons();
    }
    this.renderCrumbs();
    this.renderMap();
    this.renderTable();
  }

  private setTab(next: "countries" | "regions" | "cities") {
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

  private renderCrumbs() {
    const parts: string[] = [
      `<button type="button" class="s2-crumb ${!this.selectedCountry ? "is-active" : ""}" data-geo-reset>World</button>`
    ];
    if (this.selectedCountry) {
      parts.push('<span class="s2-crumb-sep">/</span>');
      parts.push(
        `<button type="button" class="s2-crumb ${!this.selectedCity ? "is-active" : ""}" data-crumb-country="${esc(this.selectedCountry)}">${esc(formatCountryName(this.selectedCountry))}</button>`
      );
    }
    if (this.selectedCity) {
      parts.push('<span class="s2-crumb-sep">/</span>');
      parts.push(`<span class="s2-crumb is-active">${esc(this.selectedCity)}</span>`);
    }
    this.crumbs.innerHTML = parts.join("");
    this.subtitle.textContent = this.selectedCity
      ? `Filtered to ${this.selectedCity}, ${this.selectedCountry} — click World to zoom back out.`
      : this.selectedCountry
        ? `Drilled into ${formatCountryName(this.selectedCountry)} — click any city to filter further.`
        : "Click any country or city bubble to drill down and live cross-filter the dashboard.";
  }

  private metricValue(row: GeoRow): number {
    if (this.metric === "views") return row.views ?? 0;
    if (this.metric === "ctr") return row.views > 0 ? (row.clicks / row.views) * 100 : (row.ctr ?? 0) * 100;
    return row.clicks ?? 0;
  }

  private renderMap() {
    const points: Array<{ row: GeoRow; kind: "country" | "city"; x: number; y: number; value: number; label: string }> = [];

    // Plot countries by centroid when viewing World; plot cities with exact lat/lon alongside or when drilled in
    const cityRows = this.data.cities.filter((c) => typeof c.latitude === "number" && typeof c.longitude === "number");
    const useCities = Boolean(this.selectedCountry) && cityRows.length > 0;

    if (!useCities) {
      for (const c of this.data.countries) {
        const coords = (typeof c.latitude === "number" && typeof c.longitude === "number")
          ? [c.latitude, c.longitude] as [number, number]
          : COUNTRY_CENTROIDS[c.country.toUpperCase()];
        if (!coords) continue;
        const [x, y] = project(coords[0], coords[1]);
        points.push({ row: c, kind: "country", x, y, value: this.metricValue(c), label: formatCountryName(c.country) });
      }
      // Also overlay top cities with exact lat/lon as crisp inner dots
      for (const city of cityRows.slice(0, 24)) {
        const [x, y] = project(city.latitude!, city.longitude!);
        points.push({
          row: city,
          kind: "city",
          x,
          y,
          value: this.metricValue(city),
          label: `${city.city || "Unknown"}${city.country ? `, ${city.country}` : ""}`
        });
      }
    } else {
      for (const city of cityRows) {
        const [x, y] = project(city.latitude!, city.longitude!);
        points.push({
          row: city,
          kind: "city",
          x,
          y,
          value: this.metricValue(city),
          label: `${city.city || "Unknown"}${city.region ? `, ${city.region}` : ""}`
        });
      }
    }

    const maxVal = Math.max(1, ...points.map((p) => p.value));
    const graticule: string[] = [];
    for (let x = 120; x < 960; x += 120) {
      graticule.push(`<line x1="${x}" y1="0" x2="${x}" y2="460" stroke="var(--s2-border-subtle)" stroke-width="1" />`);
    }
    for (let y = 76; y < 460; y += 76) {
      graticule.push(`<line x1="0" y1="${y}" x2="960" y2="${y}" stroke="var(--s2-border-subtle)" stroke-width="1" />`);
    }

    const lands = WORLD_LAND_PATHS.map(
      (d) => `<path d="${d}" fill="var(--s2-bg-layer-2)" stroke="var(--s2-border-strong)" stroke-width="0.9" stroke-linejoin="round" />`
    ).join("");

    const markers = points.map((pt, idx) => {
      const ratio = Math.min(1, pt.value / maxVal);
      const radius = pt.kind === "country" ? 6 + ratio * 16 : 4 + ratio * 10;
      const color = intensityColor(ratio);
      const isSelected =
        (pt.kind === "country" && this.selectedCountry === pt.row.country) ||
        (pt.kind === "city" && this.selectedCity === pt.row.city);
      const stroke = isSelected ? "#ffffff" : color;
      const fillOpacity = pt.kind === "country" ? "0.34" : "0.78";
      return `<g class="geo-marker" data-marker-idx="${idx}" tabindex="0" role="button" aria-label="${esc(pt.label)}">
        <circle cx="${pt.x}" cy="${pt.y}" r="${(radius + 4).toFixed(1)}" fill="${color}" fill-opacity="0.14" />
        <circle cx="${pt.x}" cy="${pt.y}" r="${radius.toFixed(1)}" fill="${color}" fill-opacity="${fillOpacity}" stroke="${stroke}" stroke-width="${isSelected ? 2.2 : 1.4}" />
      </g>`;
    }).join("");

    this.mapCanvas.innerHTML = `<svg viewBox="0 0 960 460" preserveAspectRatio="xMidYMid meet">
      <g class="geo-graticule">${graticule.join("")}</g>
      <g class="geo-lands">${lands}</g>
      <g class="geo-markers">${markers}</g>
    </svg>`;

    const markerNodes = this.mapCanvas.querySelectorAll<SVGGElement>(".geo-marker");
    markerNodes.forEach((node) => {
      const idx = Number(node.dataset.markerIdx);
      const pt = points[idx];
      if (!pt) return;

      const showTip = (ev: MouseEvent | FocusEvent) => {
        const r = pt.row;
        const ctr = r.views > 0 ? ((r.clicks / r.views) * 100).toFixed(1) : ((r.ctr ?? 0) * 100).toFixed(1);
        const audioPct = r.audioPlayRate !== undefined
          ? `${(r.audioPlayRate * 100).toFixed(0)}%`
          : r.views > 0 && r.audioPlays !== undefined
            ? `${((r.audioPlays / r.views) * 100).toFixed(0)}%`
            : "—";
        const handoffPct = r.handoffRate !== undefined
          ? `${(r.handoffRate * 100).toFixed(0)}%`
          : r.clicks > 0 && r.appHandoffs !== undefined
            ? `${((r.appHandoffs / r.clicks) * 100).toFixed(0)}%`
            : "—";
        const dsp = r.topPlatform || r.topDsp || "—";
        const intent = r.avgIntentScore ?? r.intentScore;

        this.tooltip.innerHTML = `
          <div style="font-weight:700;margin-bottom:0.35rem;font-size:0.82rem">${esc(pt.label)}</div>
          <dl class="chart-tooltip-stats">
            <dt>Verified views</dt><dd>${r.views.toLocaleString()}</dd>
            <dt>Qualified taps</dt><dd>${r.clicks.toLocaleString()}</dd>
            <dt>CTR</dt><dd>${ctr}%</dd>
            <dt>Audio play</dt><dd>${audioPct}</dd>
            <dt>App handoff</dt><dd>${handoffPct}</dd>
            <dt>Top DSP</dt><dd style="text-transform:capitalize">${esc(dsp)}</dd>
            <dt>Avg intent</dt><dd>${intent !== undefined ? `${Math.round(intent)}/100` : "—"}</dd>
          </dl>`;
        this.tooltip.hidden = false;

        const rect = this.mapWrap.getBoundingClientRect();
        let left = (pt.x / 960) * rect.width + 14;
        let top = (pt.y / 460) * rect.height - 16;
        if (ev instanceof MouseEvent) {
          left = ev.clientX - rect.left + 14;
          top = ev.clientY - rect.top - 16;
        }
        const maxLeft = Math.max(8, rect.width - this.tooltip.offsetWidth - 10);
        const maxTop = Math.max(8, rect.height - this.tooltip.offsetHeight - 10);
        this.tooltip.style.left = `${Math.max(8, Math.min(maxLeft, left))}px`;
        this.tooltip.style.top = `${Math.max(8, Math.min(maxTop, top))}px`;
      };

      node.addEventListener("mouseenter", showTip);
      node.addEventListener("mousemove", showTip);
      node.addEventListener("focus", showTip);
      node.addEventListener("mouseleave", () => { this.tooltip.hidden = true; });
      node.addEventListener("blur", () => { this.tooltip.hidden = true; });
      node.addEventListener("click", () => {
        if (pt.kind === "country") {
          this.selectedCountry = pt.row.country;
          this.selectedCity = "";
          this.setTab("cities");
          this.callbacks.onSelectCountry(pt.row.country);
        } else if (pt.row.city) {
          this.selectedCity = pt.row.city;
          if (pt.row.country) this.selectedCountry = pt.row.country;
          this.callbacks.onSelectCity(pt.row.city, pt.row.country);
        }
      });
    });
  }

  private renderTable() {
    const list = this.activeTab === "countries"
      ? this.data.countries
      : this.activeTab === "regions"
        ? this.data.regions
        : this.data.cities;

    this.colName.textContent = this.activeTab === "countries" ? "Country" : this.activeTab === "regions" ? "Region" : "City";

    if (!list || list.length === 0) {
      this.tableBody.innerHTML = `<tr><td colspan="7" class="muted">No ${this.activeTab} recorded for the active filter.</td></tr>`;
      return;
    }

    this.tableBody.innerHTML = list.slice(0, 40).map((row) => {
      const label = this.activeTab === "countries"
        ? formatCountryName(row.country)
        : this.activeTab === "regions"
          ? `${row.region || "Unknown"}${row.country ? `, ${row.country}` : ""}`
          : `${row.city || "Unknown"}${row.region ? `, ${row.region}` : ""}${row.country ? ` (${row.country})` : ""}`;
      const ctr = row.views > 0 ? `${((row.clicks / row.views) * 100).toFixed(1)}%` : "—";
      const audioPct = row.audioPlayRate !== undefined
        ? `${(row.audioPlayRate * 100).toFixed(0)}%`
        : row.views > 0 && row.audioPlays !== undefined
          ? `${((row.audioPlays / row.views) * 100).toFixed(0)}%`
          : "—";
      const dsp = row.topPlatform || row.topDsp || "—";
      const intent = row.avgIntentScore ?? row.intentScore;
      const clickable = this.activeTab === "countries" || this.activeTab === "cities";
      const selected =
        (this.activeTab === "countries" && this.selectedCountry === row.country) ||
        (this.activeTab === "cities" && this.selectedCity === row.city);

      return `<tr class="${clickable ? "is-clickable" : ""} ${selected ? "is-selected" : ""}"
        ${clickable ? `data-geo-row-kind="${this.activeTab === "countries" ? "country" : "city"}"` : ""}
        data-country="${esc(row.country)}"
        data-city="${esc(row.city ?? "")}">
        <td><strong>${esc(label)}</strong></td>
        <td class="num">${row.views.toLocaleString()}</td>
        <td class="num" style="color:var(--s2-positive);font-weight:650">${row.clicks.toLocaleString()}</td>
        <td class="num">${ctr}</td>
        <td class="num">${audioPct}</td>
        <td style="text-transform:capitalize">${esc(dsp)}</td>
        <td class="num">${intent !== undefined ? Math.round(intent) : "—"}</td>
      </tr>`;
    }).join("");
  }
}

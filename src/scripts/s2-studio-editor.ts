import type { GeoRoutingRule, Platform } from "@lib/types";

interface StudioConfig {
  mode: "create" | "edit";
  linkId?: string;
  importEndpoint: string;
  previewEndpoint: string;
}

const PLATFORMS: Array<{ key: Platform; label: string }> = [
  { key: "spotify", label: "Spotify" },
  { key: "apple", label: "Apple Music" },
  { key: "youtube", label: "YouTube Music" },
  { key: "soundcloud", label: "SoundCloud" },
  { key: "bandcamp", label: "Bandcamp" },
  { key: "deezer", label: "Deezer" },
  { key: "tidal", label: "TIDAL" },
  { key: "amazon", label: "Amazon Music" },
  { key: "other", label: "Other" }
];

const toast = (msg: string, variant = "neutral") =>
  (window as unknown as { s2Toast?: (m: string, v?: string) => void }).s2Toast?.(msg, variant);

function esc(v: unknown): string {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function slugify(input: string): string {
  return input
    .toLowerCase()
    .replace(/['"]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 72);
}

function toDatetimeLocal(iso?: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.length >= 10 ? `${iso.slice(0, 10)}T00:00` : "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function fromDatetimeLocal(raw: string): string | null {
  if (!raw) return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? raw : date.toISOString();
}

function isValidHttpUrl(raw: string): boolean {
  if (!raw) return true;
  try {
    const u = new URL(raw);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

function extractSpotifyTrackUri(url: string): string | null {
  const m = url.match(/open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/([A-Za-z0-9]{22})/);
  if (m) return `spotify:track:${m[1]}`;
  if (/^spotify:track:[A-Za-z0-9]{22}$/.test(url.trim())) return url.trim();
  return null;
}

function initStudioEditor() {
  const root = document.querySelector<HTMLElement>("[data-s2-studio]");
  const form = document.querySelector<HTMLFormElement>("#linkForm");
  if (!root || !form) return;

  const config: StudioConfig = {
    mode: root.dataset.studioMode === "edit" ? "edit" : "create",
    linkId: root.dataset.linkId || undefined,
    importEndpoint: root.dataset.importEndpoint || "/api/admin/import-track",
    previewEndpoint: "/admin/preview"
  };

  const draftKey = `linkbeam_studio_draft_${config.linkId || "new"}`;
  const dirtyBadge = document.querySelector<HTMLElement>("#studioDirtyBadge");
  const draftBanner = document.querySelector<HTMLElement>("#studioDraftBanner");
  const saveStatus = document.querySelector<HTMLElement>("#saveStatus");
  const previewFrame = document.querySelector<HTMLIFrameElement>("#linkPreviewFrame");
  const previewBezel = document.querySelector<HTMLElement>("#studioPreviewBezel");
  const previewStatus = document.querySelector<HTMLElement>("#studioPreviewStatus");
  const paletteSwatches = document.querySelector<HTMLElement>("#studioPaletteSwatches");
  const paletteSwatchesStage = document.querySelector<HTMLElement>("#studioStageSwatches");

  let previewModeOverride: "auto" | "live" | "presave" = "auto";
  let previewTimer = 0;
  let previewSeq = 0;
  let draftTimer = 0;
  let geoRules: GeoRoutingRule[] = [];

  const qVal = (selector: string): string =>
    ((document.querySelector(selector) as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null)?.value ?? "").trim();

  const setVal = (selector: string, next?: string | null) => {
    const el = document.querySelector(selector) as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null;
    if (el && next !== undefined && next !== null) el.value = next;
  };

  const fillIfEmpty = (selector: string, next?: string | null) => {
    const el = document.querySelector<HTMLInputElement>(selector);
    if (el && next && !el.value.trim()) el.value = next;
  };

  function markDirty(dirty = true) {
    if (dirtyBadge) {
      dirtyBadge.textContent = dirty ? "Unsaved changes" : "Saved";
      dirtyBadge.className = `badge ${dirty ? "warn" : "success"}`;
    }
    if (dirty) {
      window.clearTimeout(draftTimer);
      draftTimer = window.setTimeout(saveDraftToStorage, 500);
    }
  }

  // ── 1. Inspector Tabs ────────────────────────────────────────────────────
  const tabBtns = root.querySelectorAll<HTMLButtonElement>("[data-studio-tab]");
  const tabPanels = root.querySelectorAll<HTMLElement>("[data-studio-panel]");

  function setActiveTab(name: string) {
    for (const btn of tabBtns) {
      const on = btn.dataset.studioTab === name;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-selected", String(on));
    }
    for (const panel of tabPanels) {
      panel.hidden = panel.dataset.studioPanel !== name;
    }
  }

  for (const btn of tabBtns) {
    btn.addEventListener("click", () => {
      if (btn.dataset.studioTab) setActiveTab(btn.dataset.studioTab);
    });
  }

  // ── 2. Drag-and-Drop + Keyboard DSP Reordering & URL Validation ──────────
  const destList = document.querySelector<HTMLElement>("#studioDestList");
  let draggedItem: HTMLElement | null = null;

  function validateDestRow(row: HTMLElement) {
    const input = row.querySelector<HTMLInputElement>("input[name^='destinations.']");
    const pill = row.querySelector<HTMLElement>("[data-url-status]");
    if (!input) return;
    const val = input.value.trim();
    row.classList.toggle("has-value", val !== "");
    if (!pill) return;
    if (!val) {
      pill.textContent = "";
      pill.className = "dest-url-pill";
    } else if (isValidHttpUrl(val)) {
      pill.textContent = "Valid";
      pill.className = "dest-url-pill is-valid";
    } else {
      pill.textContent = "Invalid URL";
      pill.className = "dest-url-pill is-invalid";
    }
  }

  if (destList) {
    for (const row of destList.querySelectorAll<HTMLElement>(".studio-dest-item")) {
      validateDestRow(row);

      row.addEventListener("dragstart", (e) => {
        draggedItem = row;
        row.classList.add("is-dragging");
        e.dataTransfer?.setData("text/plain", row.dataset.platform || "");
      });

      row.addEventListener("dragend", () => {
        row.classList.remove("is-dragging");
        draggedItem = null;
        markDirty(true);
        schedulePreview();
      });

      row.addEventListener("dragover", (e) => {
        e.preventDefault();
        if (!draggedItem || draggedItem === row) return;
        const rect = row.getBoundingClientRect();
        const after = e.clientY > rect.top + rect.height / 2;
        if (after) row.parentNode?.insertBefore(draggedItem, row.nextSibling);
        else row.parentNode?.insertBefore(draggedItem, row);
      });
    }

    destList.addEventListener("input", (e) => {
      const row = (e.target as Element).closest<HTMLElement>(".studio-dest-item");
      if (row) validateDestRow(row);
    });

    destList.addEventListener("click", (e) => {
      const target = e.target as Element;
      const upBtn = target.closest<HTMLButtonElement>("[data-move-up]");
      const downBtn = target.closest<HTMLButtonElement>("[data-move-down]");
      const row = target.closest<HTMLElement>(".studio-dest-item");
      if (!row) return;
      if (upBtn && row.previousElementSibling) {
        row.parentNode?.insertBefore(row, row.previousElementSibling);
        markDirty(true);
        schedulePreview();
      } else if (downBtn && row.nextElementSibling) {
        row.parentNode?.insertBefore(row, row.nextElementSibling.nextSibling);
        markDirty(true);
        schedulePreview();
      }
    });
  }

  // ── 3. Audio Preview Hook Tester & Spotify URI Helper ────────────────────
  const audioInput = document.querySelector<HTMLInputElement>("#previewAudioUrl");
  const audioTestBtn = document.querySelector<HTMLButtonElement>("#studioAudioTestBtn");
  const audioEl = document.querySelector<HTMLAudioElement>("#studioAudioPlayer");
  const audioStatus = document.querySelector<HTMLElement>("#studioAudioStatus");
  const extractUriBtn = document.querySelector<HTMLButtonElement>("#studioExtractSpotifyUri");

  audioTestBtn?.addEventListener("click", async () => {
    if (!audioEl || !audioInput) return;
    const url = audioInput.value.trim();
    if (!url || !isValidHttpUrl(url)) {
      if (audioStatus) audioStatus.textContent = "Enter a valid MP3/M4A preview URL first.";
      return;
    }
    if (!audioEl.paused && audioEl.src === url) {
      audioEl.pause();
      audioTestBtn.textContent = "Test 30s Preview";
      if (audioStatus) audioStatus.textContent = "Paused";
      return;
    }
    audioEl.src = url;
    try {
      await audioEl.play();
      audioTestBtn.textContent = "Pause Preview";
      if (audioStatus) audioStatus.textContent = "Playing preview…";
    } catch {
      if (audioStatus) audioStatus.textContent = "Browser blocked or failed to load audio URL.";
    }
  });

  audioEl?.addEventListener("ended", () => {
    if (audioTestBtn) audioTestBtn.textContent = "Test 30s Preview";
    if (audioStatus) audioStatus.textContent = "Finished";
  });

  extractUriBtn?.addEventListener("click", () => {
    const spUrl = qVal("#dest-spotify");
    const uri = extractSpotifyTrackUri(spUrl);
    if (uri) {
      setVal("#spotifyTrackUri", uri);
      markDirty(true);
      toast(`Extracted ${uri}`, "positive");
    } else {
      toast("Paste a Spotify track URL in Destinations first", "neutral");
    }
  });

  // ── 4. Visual Geo-Routing Rules Builder ──────────────────────────────────
  const geoListEl = document.querySelector<HTMLElement>("#studioGeoRulesList");
  const addGeoRuleBtn = document.querySelector<HTMLButtonElement>("#studioAddGeoRule");
  const geoJsonInput = document.querySelector<HTMLInputElement>("#geoRoutingJson");

  function parseInitialGeoRules() {
    const raw = geoJsonInput?.value?.trim();
    if (!raw) {
      geoRules = [];
      return;
    }
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        geoRules = parsed.filter((r) => r && typeof r.country === "string");
      }
    } catch {
      geoRules = [];
    }
  }

  function syncGeoJson() {
    const cleaned: GeoRoutingRule[] = geoRules
      .map((r) => {
        const country = r.country.trim().toUpperCase().slice(0, 2);
        if (!country) return null;
        const rule: GeoRoutingRule = { country };
        if (r.preferredPlatform) rule.preferredPlatform = r.preferredPlatform;
        if (r.urlOverrides && Object.keys(r.urlOverrides).length > 0) {
          rule.urlOverrides = r.urlOverrides;
        }
        return rule;
      })
      .filter((r): r is GeoRoutingRule => r !== null);
    if (geoJsonInput) geoJsonInput.value = cleaned.length > 0 ? JSON.stringify(cleaned) : "";
  }

  function renderGeoRules() {
    if (!geoListEl) return;
    if (geoRules.length === 0) {
      geoListEl.innerHTML = '<p class="muted" style="margin:0;font-size:0.8rem">No regional overrides yet. Example: prioritize Apple Music in JP or Deezer in FR.</p>';
      syncGeoJson();
      return;
    }

    geoListEl.innerHTML = geoRules.map((rule, idx) => {
      const pref = rule.preferredPlatform || "spotify";
      const overrideUrl = rule.urlOverrides?.[pref] ?? "";
      const options = PLATFORMS.map(
        (p) => `<option value="${p.key}" ${pref === p.key ? "selected" : ""}>${p.label}</option>`
      ).join("");
      return `<div class="geo-rule-row" data-rule-idx="${idx}">
        <input class="geo-country-input" data-rule-field="country" maxlength="2" placeholder="US" value="${esc(rule.country)}" aria-label="Country ISO2" />
        <select data-rule-field="preferredPlatform" aria-label="Preferred DSP">${options}</select>
        <input data-rule-field="overrideUrl" placeholder="Optional override URL (https://…)" value="${esc(overrideUrl)}" aria-label="Override URL" />
        <button type="button" class="button ghost sm icon-only" data-remove-rule="${idx}" aria-label="Remove rule">×</button>
      </div>`;
    }).join("");
    syncGeoJson();
  }

  addGeoRuleBtn?.addEventListener("click", () => {
    geoRules.push({ country: "", preferredPlatform: "spotify" });
    renderGeoRules();
    markDirty(true);
  });

  geoListEl?.addEventListener("input", (e) => {
    const target = e.target as HTMLInputElement | HTMLSelectElement;
    const row = target.closest<HTMLElement>("[data-rule-idx]");
    if (!row) return;
    const idx = Number(row.dataset.ruleIdx);
    const rule = geoRules[idx];
    if (!rule) return;
    const field = target.dataset.ruleField;
    if (field === "country") rule.country = target.value.toUpperCase();
    if (field === "preferredPlatform") rule.preferredPlatform = target.value as Platform;
    if (field === "overrideUrl") {
      const pref = rule.preferredPlatform || "spotify";
      const u = target.value.trim();
      rule.urlOverrides = u ? { [pref]: u } : undefined;
    }
    syncGeoJson();
    markDirty(true);
  });

  geoListEl?.addEventListener("click", (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>("[data-remove-rule]");
    if (!btn) return;
    geoRules.splice(Number(btn.dataset.removeRule), 1);
    renderGeoRules();
    markDirty(true);
  });

  parseInitialGeoRules();
  renderGeoRules();

  // ── 5. Artwork Palette Swatches ──────────────────────────────────────────
  function renderPaletteSwatches(raw: string) {
    const targets = [paletteSwatches, paletteSwatchesStage].filter(Boolean) as HTMLElement[];
    if (targets.length === 0) return;
    let colors: string[] = [];
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        const id = parsed.visualIdentity || parsed;
        for (const key of ["backgroundBase", "backgroundTintedBase", "textBrightAccent", "textBase", "textSubdued"]) {
          const c = id?.[key];
          if (c && typeof c.red === "number") {
            colors.push(`rgb(${c.red} ${c.green} ${c.blue})`);
          }
        }
      } catch {
        // ignore invalid palette JSON
      }
    }
    const html = colors.length > 0
      ? colors.map((c) => `<span class="s2-swatch-dot" style="background:${c}" title="${c}"></span>`).join("")
      : '<span class="muted" style="font-size:0.74rem">Import track artwork to extract palette</span>';
    for (const t of targets) t.innerHTML = html;

    // Also update PageStyleFields CSS variables
    const fields = document.querySelector<HTMLElement>("[data-page-style-fields]");
    if (fields && colors.length > 0) {
      fields.style.setProperty("--card-tint", colors[1] || colors[0]);
      fields.style.setProperty("--card-bg", colors[0]);
      if (colors[2]) fields.style.setProperty("--card-primary", colors[2]);
    }
  }

  renderPaletteSwatches(qVal("#trackPalette"));

  // ── 6. Sticky Live Preview Stage (Device Switcher + Mode Override) ───────
  const deviceGroup = document.querySelector<HTMLElement>("#studioDeviceGroup");
  const modeGroup = document.querySelector<HTMLElement>("#studioPreviewModeGroup");

  deviceGroup?.addEventListener("click", (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>("[data-device]");
    if (!btn || !previewBezel) return;
    const device = btn.dataset.device || "ig";
    previewBezel.dataset.device = device;
    for (const s of deviceGroup.querySelectorAll<HTMLButtonElement>("[data-device]")) {
      const on = s === btn;
      s.classList.toggle("is-active", on);
      s.setAttribute("aria-pressed", String(on));
    }
  });

  modeGroup?.addEventListener("click", (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>("[data-preview-mode]");
    if (!btn) return;
    previewModeOverride = (btn.dataset.previewMode as "auto" | "live" | "presave") || "auto";
    for (const s of modeGroup.querySelectorAll<HTMLButtonElement>("[data-preview-mode]")) {
      const on = s === btn;
      s.classList.toggle("is-active", on);
      s.setAttribute("aria-pressed", String(on));
    }
    void refreshPreview();
  });

  function collectDestinations(): Record<string, string> {
    const destinations: Record<string, string> = {};
    for (const input of form!.querySelectorAll<HTMLInputElement>("[name^='destinations.']")) {
      destinations[input.name.replace("destinations.", "")] = input.value.trim();
    }
    return destinations;
  }

  function collectPreviewDraft() {
    const dests: Record<string, string> = {};
    for (const [k, v] of Object.entries(collectDestinations())) {
      if (v) dests[k] = v;
    }

    const formMode = (qVal("#mode") || "live") as "live" | "presave";
    let mode = formMode;
    let releaseAt = fromDatetimeLocal(qVal("#releaseAt"));

    if (previewModeOverride === "live") {
      mode = "live";
    } else if (previewModeOverride === "presave") {
      mode = "presave";
      if (!releaseAt || new Date(releaseAt).getTime() <= Date.now()) {
        releaseAt = new Date(Date.now() + 7 * 86_400_000).toISOString();
      }
    }

    const artworkUrl = qVal("#artworkUrl") || document.querySelector<HTMLImageElement>("#artworkPreview")?.getAttribute("src") || "";

    return {
      title: qVal("#title") || qVal("#linkName") || "Track title",
      artistName: qVal("#artistName") || "Artist name",
      isrc: qVal("#isrc") || undefined,
      artworkUrl: artworkUrl || undefined,
      palette: qVal("#trackPalette") || undefined,
      releaseAt,
      mode,
      pageBackgroundStyle: form!.querySelector<HTMLInputElement>("input[name='pageBackgroundStyle']:checked")?.value || "blur",
      buttonStyle: form!.querySelector<HTMLInputElement>("input[name='buttonStyle']:checked")?.value || "monochrome",
      pageStyleOptions: typeof (window as unknown as { collectPageStyleOptions?: () => unknown }).collectPageStyleOptions === "function"
        ? (window as unknown as { collectPageStyleOptions: () => unknown }).collectPageStyleOptions()
        : undefined,
      destinations: dests
    };
  }

  async function refreshPreview() {
    if (!previewFrame) return;
    const seq = ++previewSeq;
    if (previewStatus) previewStatus.textContent = "Updating…";
    try {
      const response = await fetch(config.previewEndpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(collectPreviewDraft()),
        credentials: "same-origin"
      });
      if (!response.ok || seq !== previewSeq) return;
      const html = await response.text();
      if (seq !== previewSeq) return;
      previewFrame.srcdoc = html;
      if (previewStatus) previewStatus.textContent = "Live";
    } catch {
      if (previewStatus) previewStatus.textContent = "Offline";
    }
  }

  function schedulePreview() {
    window.clearTimeout(previewTimer);
    previewTimer = window.setTimeout(refreshPreview, 260);
  }

  // Style card highlight sync
  function syncStyleCards(name: string) {
    for (const input of form!.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)) {
      input.closest(".style-card")?.classList.toggle("is-selected", input.checked);
    }
  }

  // Watch all inputs for dirty tracking + live preview
  const onFieldMutate = (ev: Event) => {
    const target = ev.target as HTMLInputElement;
    if (target?.name === "pageBackgroundStyle" || target?.name === "buttonStyle") {
      syncStyleCards(target.name);
    }
    markDirty(true);
    schedulePreview();
  };
  form.addEventListener("input", onFieldMutate);
  form.addEventListener("change", onFieldMutate);
  syncStyleCards("pageBackgroundStyle");
  syncStyleCards("buttonStyle");

  // Release date auto-syncs mode hint
  const releaseInput = document.querySelector<HTMLInputElement>("#releaseAt");
  const modeSelect = document.querySelector("#mode") as HTMLSelectElement | null;
  const modeHint = document.querySelector<HTMLElement>("#modeHint");

  function syncModeFromRelease() {
    if (!releaseInput || !modeSelect || !modeHint) return;
    const raw = releaseInput.value.trim();
    if (!raw) {
      modeSelect.value = "live";
      modeHint.textContent = "No release date — live immediately.";
      return;
    }
    const d = new Date(raw);
    if (!Number.isNaN(d.getTime()) && d.getTime() > Date.now()) {
      modeSelect.value = "presave";
      modeHint.textContent = "Future release date — Pre-release until launch.";
    } else {
      modeSelect.value = "live";
      modeHint.textContent = "Release date passed — Live now.";
    }
  }
  releaseInput?.addEventListener("change", syncModeFromRelease);

  // ── 7. Autosave Draft in localStorage ────────────────────────────────────
  function collectFormPayload(extra: Record<string, unknown> = {}) {
    const oauthInput = document.querySelector<HTMLInputElement>("#oauthPresaveEnabled");
    const clickEvent = qVal("#clickEventName");
    const learningEvent = qVal("#learningClickEventName");
    const previewAudio = qVal("#previewAudioUrl");
    const spUri = qVal("#spotifyTrackUri");
    const spBehavior = qVal("#spotifyOpenBehavior");
    const spContext = qVal("#spotifyContextUrl");
    syncGeoJson();

    const body: Record<string, unknown> = {
      trackId: qVal("#trackId"),
      linkName: qVal("#linkName"),
      slug: qVal("#slug"),
      mode: qVal("#mode") || "live",
      releaseAt: fromDatetimeLocal(qVal("#releaseAt")),
      destinations: collectDestinations(),
      pageBackgroundStyle: form!.querySelector<HTMLInputElement>("input[name='pageBackgroundStyle']:checked")?.value || "blur",
      buttonStyle: form!.querySelector<HTMLInputElement>("input[name='buttonStyle']:checked")?.value || "monochrome",
      pageStyleOptions: typeof (window as unknown as { collectPageStyleOptions?: () => unknown }).collectPageStyleOptions === "function"
        ? (window as unknown as { collectPageStyleOptions: () => unknown }).collectPageStyleOptions()
        : undefined,
      previewAudioUrl: previewAudio || null,
      geoRoutingJson: geoJsonInput?.value?.trim() || null,
      oauthPresaveEnabled: Boolean(oauthInput?.checked),
      spotifyTrackUri: spUri || null,
      ...extra
    };

    if (spBehavior) body.spotifyOpenBehavior = spBehavior;
    if (document.querySelector("#spotifyContextUrl")) body.spotifyContextUrl = spContext || null;
    if (document.querySelector("#clickEventName")) body.clickEventName = clickEvent || null;
    if (document.querySelector("#learningClickEventName")) body.learningClickEventName = learningEvent || null;

    return body;
  }

  function saveDraftToStorage() {
    try {
      const snap = {
        savedAt: Date.now(),
        linkName: qVal("#linkName"),
        slug: qVal("#slug"),
        mode: qVal("#mode"),
        releaseAt: qVal("#releaseAt"),
        previewAudioUrl: qVal("#previewAudioUrl"),
        spotifyTrackUri: qVal("#spotifyTrackUri"),
        oauthPresaveEnabled: Boolean(document.querySelector<HTMLInputElement>("#oauthPresaveEnabled")?.checked),
        geoRoutingJson: geoJsonInput?.value ?? "",
        destinations: collectDestinations()
      };
      localStorage.setItem(draftKey, JSON.stringify(snap));
    } catch {
      // storage quota ignored
    }
  }

  function checkSavedDraft() {
    if (!draftBanner) return;
    try {
      const raw = localStorage.getItem(draftKey);
      if (!raw) return;
      const snap = JSON.parse(raw);
      if (!snap || Date.now() - Number(snap.savedAt ?? 0) > 7 * 86_400_000) {
        localStorage.removeItem(draftKey);
        return;
      }
      draftBanner.hidden = false;
      draftBanner.querySelector("[data-restore-draft]")?.addEventListener("click", () => {
        if (snap.linkName) setVal("#linkName", snap.linkName);
        if (snap.slug) setVal("#slug", snap.slug);
        if (snap.mode) setVal("#mode", snap.mode);
        if (snap.releaseAt !== undefined) setVal("#releaseAt", snap.releaseAt);
        if (snap.previewAudioUrl !== undefined) setVal("#previewAudioUrl", snap.previewAudioUrl);
        if (snap.spotifyTrackUri !== undefined) setVal("#spotifyTrackUri", snap.spotifyTrackUri);
        const oauthEl = document.querySelector<HTMLInputElement>("#oauthPresaveEnabled");
        if (oauthEl && snap.oauthPresaveEnabled !== undefined) oauthEl.checked = Boolean(snap.oauthPresaveEnabled);
        if (snap.geoRoutingJson !== undefined && geoJsonInput) {
          geoJsonInput.value = snap.geoRoutingJson;
          parseInitialGeoRules();
          renderGeoRules();
        }
        for (const [k, v] of Object.entries(snap.destinations ?? {})) {
          const inp = document.querySelector<HTMLInputElement>(`#dest-${k}`);
          if (inp && typeof v === "string") {
            inp.value = v;
            const row = inp.closest<HTMLElement>(".studio-dest-item");
            if (row) validateDestRow(row);
          }
        }
        draftBanner.hidden = true;
        markDirty(true);
        schedulePreview();
        toast("Autosaved draft restored", "informative");
      });
      draftBanner.querySelector("[data-discard-draft]")?.addEventListener("click", () => {
        localStorage.removeItem(draftKey);
        draftBanner.hidden = true;
      });
    } catch {
      // ignore
    }
  }
  checkSavedDraft();

  // ── 8. Metadata Import (New) & Refresh (Edit) ────────────────────────────
  const importInput = document.querySelector<HTMLInputElement>("#importInput");
  const importBtn = document.querySelector<HTMLButtonElement>("#importButton");
  const importStatus = document.querySelector<HTMLElement>("#importStatus");
  const artworkPreview = document.querySelector<HTMLImageElement>("#artworkPreview");
  const metadataSource = document.querySelector<HTMLInputElement>("#metadataSource");
  const refreshMetadataBtn = document.querySelector<HTMLButtonElement>("#refreshMetadataButton");
  const metadataStatus = document.querySelector<HTMLElement>("#metadataStatus");

  async function runTrackImport(sourceOverride?: string, isRefresh = false) {
    const source = (sourceOverride ?? (isRefresh ? metadataSource?.value : importInput?.value) ?? "").trim();
    const statusEl = isRefresh ? metadataStatus : importStatus;
    if (!source) {
      if (statusEl) statusEl.textContent = "Paste a streaming URL or ISRC first.";
      return null;
    }
    if (statusEl) statusEl.textContent = isRefresh ? "Refreshing metadata…" : "Fetching metadata…";
    const artistNames = qVal("#artistName").split(/\s*,\s*/).map((s) => s.trim()).filter(Boolean);

    const response = await fetch(config.importEndpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        importInput: source,
        trackId: qVal("#trackId") || undefined,
        isrc: qVal("#isrc") || undefined,
        title: qVal("#title") || undefined,
        artistName: qVal("#artistName") || undefined,
        artistNames: artistNames.length > 0 ? artistNames : undefined,
        releaseAt: fromDatetimeLocal(qVal("#releaseAt")) ?? undefined
      })
    });
    const data = (await response.json().catch(() => ({}))) as Record<string, any>;
    if (!response.ok) {
      if (statusEl) statusEl.textContent = data.error || "Could not read that link.";
      toast(data.error || "Metadata import failed", "negative");
      return null;
    }
    const imported = data.imported || {};
    if (data.track?.id) setVal("#trackId", data.track.id);
    if (imported.isrc) setVal("#isrc", imported.isrc);
    if (imported.title) {
      setVal("#title", imported.title);
      if (isRefresh) setVal("#linkName", imported.title);
      else fillIfEmpty("#linkName", imported.title);
      if (!isRefresh) fillIfEmpty("#slug", slugify(imported.title));
    }
    if (imported.artistName || imported.artistNames?.length) {
      setVal("#artistName", (imported.artistNames || []).join(", ") || imported.artistName);
    }
    if (imported.releaseAt) {
      setVal("#releaseAt", toDatetimeLocal(imported.releaseAt));
      syncModeFromRelease();
    }
    if (imported.artworkUrl) {
      setVal("#artworkUrl", imported.artworkUrl);
      if (artworkPreview) {
        artworkPreview.src = imported.artworkUrl;
        artworkPreview.hidden = false;
      }
    }
    if (imported.palette) {
      const pJson = typeof imported.palette === "string" ? imported.palette : JSON.stringify(imported.palette);
      setVal("#trackPalette", pJson);
      renderPaletteSwatches(pJson);
    }
    for (const [platform, url] of Object.entries(imported.destinations || {})) {
      if (typeof url !== "string" || !url) continue;
      const inp = document.querySelector<HTMLInputElement>(`#dest-${platform}`);
      if (inp && (isRefresh || !inp.value.trim())) {
        inp.value = url;
        const row = inp.closest<HTMLElement>(".studio-dest-item");
        if (row) validateDestRow(row);
      }
      if (platform === "spotify" && !qVal("#spotifyTrackUri")) {
        const uri = extractSpotifyTrackUri(url);
        if (uri) setVal("#spotifyTrackUri", uri);
      }
    }

    if (statusEl) {
      statusEl.textContent = imported.title
        ? `Loaded ${imported.title}${imported.artistName ? ` — ${imported.artistName}` : ""}.`
        : "Metadata fetched.";
    }
    markDirty(true);
    void refreshPreview();
    return data;
  }

  importBtn?.addEventListener("click", () => { void runTrackImport(undefined, false); });

  refreshMetadataBtn?.addEventListener("click", async () => {
    refreshMetadataBtn.disabled = true;
    try {
      const res = await runTrackImport(undefined, true);
      if (res && config.mode === "edit" && config.linkId) {
        if (metadataStatus) metadataStatus.textContent = "Saving refreshed link…";
        const saved = await submitSave();
        if (saved) {
          toast("Metadata refreshed and saved", "positive");
          window.setTimeout(() => window.location.reload(), 350);
        }
      }
    } finally {
      refreshMetadataBtn.disabled = false;
    }
  });

  // Auto-import on paste into destination fields when creating a new link
  if (config.mode === "create") {
    let autoImporting = false;
    const autoImportFrom = async (input: HTMLInputElement) => {
      const url = input.value.trim();
      if (autoImporting || !/^https?:\/\//i.test(url)) return;
      if (qVal("#title") && qVal("#trackId")) return;
      autoImporting = true;
      await runTrackImport(url, false);
      autoImporting = false;
    };
    for (const input of form.querySelectorAll<HTMLInputElement>("[name^='destinations.']")) {
      input.addEventListener("paste", () => window.setTimeout(() => { void autoImportFrom(input); }, 0));
    }
  }

  // ── 9. Save / Create / Publish / Archive / Delete + Cmd+S ────────────────
  async function submitSave(): Promise<boolean> {
    if (saveStatus) saveStatus.textContent = "Saving…";

    if (config.mode === "create") {
      let trackId = qVal("#trackId");
      if (!trackId) {
        if (saveStatus) saveStatus.textContent = "Creating track…";
        const importData = await runTrackImport(undefined, false);
        if (!importData?.track?.id) {
          if (saveStatus) saveStatus.textContent = "Import a track or add a title and artist first.";
          toast("Import a track first", "negative");
          return false;
        }
        trackId = importData.track.id;
        setVal("#trackId", trackId);
      }

      const response = await fetch("/api/admin/links", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(collectFormPayload({ trackId }))
      });
      const data = (await response.json().catch(() => ({}))) as { link?: { id: string }; error?: string };
      if (!response.ok) {
        if (saveStatus) saveStatus.textContent = data.error || "Save failed.";
        toast(data.error || "Could not create link", "negative");
        return false;
      }
      localStorage.removeItem(draftKey);
      markDirty(false);
      toast("Smartlink created", "positive");
      window.location.href = `/admin/links/${data.link?.id}`;
      return true;
    }

    // Edit mode
    const response = await fetch(`/api/admin/links/${config.linkId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(collectFormPayload())
    });
    const data = (await response.json().catch(() => ({}))) as { error?: string };
    if (!response.ok) {
      if (saveStatus) saveStatus.textContent = data.error || "Save failed.";
      toast(data.error || "Save failed", "negative");
      return false;
    }
    localStorage.removeItem(draftKey);
    markDirty(false);
    if (saveStatus) saveStatus.textContent = "Saved.";
    toast("Changes saved", "positive");
    return true;
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void submitSave();
  });

  document.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      void submitSave();
    }
  });

  document.querySelector("#publishButton")?.addEventListener("click", async () => {
    if (!config.linkId) return;
    if (saveStatus) saveStatus.textContent = "Publishing…";
    const response = await fetch(`/api/admin/links/${config.linkId}/publish`, { method: "POST" });
    const data = (await response.json().catch(() => ({}))) as { link?: { slug: string }; error?: string };
    if (response.ok) {
      if (saveStatus) saveStatus.textContent = `Published at /${data.link?.slug}.`;
      toast(`Published at /${data.link?.slug}`, "positive");
    } else {
      if (saveStatus) saveStatus.textContent = data.error || "Publish failed.";
      toast(data.error || "Publish failed", "negative");
    }
  });

  document.querySelector("#archiveButton")?.addEventListener("click", async () => {
    if (!config.linkId) return;
    if (saveStatus) saveStatus.textContent = "Archiving…";
    const response = await fetch(`/api/admin/links/${config.linkId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(collectFormPayload({ status: "archived" }))
    });
    const data = (await response.json().catch(() => ({}))) as { error?: string };
    if (response.ok) {
      if (saveStatus) saveStatus.textContent = "Archived.";
      toast("Link archived", "informative");
    } else {
      if (saveStatus) saveStatus.textContent = data.error || "Archive failed.";
    }
  });

  document.querySelector("#deleteButton")?.addEventListener("click", async () => {
    if (!config.linkId) return;
    const name = qVal("#linkName") || "this link";
    const confirmed = prompt(`Delete “${name}”? This removes the link and its analytics. Type DELETE to continue.`);
    if (confirmed !== "DELETE") return;
    const response = await fetch(`/api/admin/links/${config.linkId}`, { method: "DELETE" });
    if (response.ok) {
      localStorage.removeItem(draftKey);
      window.location.href = "/admin";
      return;
    }
    const data = (await response.json().catch(() => ({}))) as { error?: string };
    toast(data.error || "Delete failed", "negative");
  });

  // Trigger initial preview paint
  void refreshPreview();
}

initStudioEditor();

# Linkbeam Design System (Adobe Spectrum 2 Admin)

Brand tokens and surface rules for the Linkbeam **Adobe Spectrum 2** admin workspace and marketing shell. Public fan link pages follow **release-first** branding per `PRODUCT.md` — artwork-derived palettes only, zero Linkbeam marks.

## Brand

| Token | Value |
|-------|-------|
| Name | Linkbeam |
| Tagline | Fast first-party music smartlinks |
| Voice | Crisp, studio-grade, zero-clutter |

## Color — Admin (Adobe Spectrum 2 Dark & Light)

Defined in `src/styles/spectrum2.css` (imported by `src/layouts/AdminLayout.astro`) with legacy compatibility aliases preserved in `src/styles/global.css`. Supports `[data-s2-theme="dark"]` (default) and `[data-s2-theme="light"]`, persisted in `localStorage` without flash.

| Token | Dark | Light | Role |
|-------|------|-------|------|
| `--s2-bg-canvas` (`--s2-gray-25`) | `#141414` | `#f8f8f8` | Workspace canvas |
| `--s2-bg-layer-1` (`--s2-gray-50`) | `#1d1d1d` | `#ffffff` | Primary cards, panels, rails |
| `--s2-bg-layer-2` (`--s2-gray-100`) | `#262626` | `#f2f2f2` | Controls, hover rows, secondary wells |
| `--s2-bg-elevated` (`--s2-gray-200`) | `#323232` | `#ffffff` | Popovers, active pills, toasts |
| `--s2-accent` | `#3b63fb` | `#3b63fb` | S2 Accent Blue CTAs, focus ring, selection |
| `--s2-positive` | `#33ab84` | `#2d9d78` | Qualified taps, healthy CAPI, live state |
| `--s2-notice` | `#e68619` | `#d97706` | Pre-release state, warnings |
| `--s2-negative` | `#e34850` | `#d7373f` | Errors, blocked bot/datacenter traffic |

### S2 Categorical Data-Viz Palette

Used across timeseries charts, geo choropleths, conversion funnels, and attribution splits:
`--s2-viz-indigo` (`#5c7cfa`), `--s2-viz-celery` (`#33ab84`), `--s2-viz-magenta` (`#e64980`), `--s2-viz-cyan` (`#22b8cf`), `--s2-viz-yellow` (`#fcc419`), `--s2-viz-fuchsia` (`#cc5de8`), `--s2-viz-chartreuse` (`#94d82d`), `--s2-viz-orange` (`#ff922b`).

## Geometry, Motion & Typography

- **Radii:** `8px` controls (`--s2-radius-control`), `12px` panels (`--s2-radius-panel`), `16px` dialogs/modals (`--s2-radius-dialog`), `9999px` pill buttons, switches, badges, and segmented controls (`--s2-radius-pill`).
- **Focus:** `2px` solid `--s2-accent` with `2px` offset.
- **Tactile Press Physics:** `transform: scale(0.98)` on active button press; respects `prefers-reduced-motion`.
- **Typography:** System UI sans (`--linkbeam-font-sans`) with `font-variant-numeric: tabular-nums` across all KPIs, charts, and tables; `--linkbeam-font-mono` for slugs, ISRCs, and URIs.

## Workspace Patterns

- **Global Catalog (`src/pages/admin/index.astro`):** KPI hero strip, instant search + S2 pill filter toolbar, release table with CTR bars & sparklines, and async global Geo & DSP markets panel.
- **Link Analytics (`src/pages/admin/links/[id]/index.astro`):** Left-rail navigation, sticky global control bar with live cross-filter chips, interactive high-DPI canvas timeseries, 6-step conversion funnel, interactive world map with Country → Region → City drill-down, traffic quality shield, closed-loop DSP stream attribution + CSV importer, and multi-network CAPI / OAuth pre-save panels.
- **Creative Studio Editor (`src/pages/admin/links/[id]/edit.astro`, `src/pages/admin/links/new.astro`):** Split-pane Adobe Express-style editor with 4 inspector tabs (`Release & DSPs`, `Design & Motion`, `Audio & Pre-Save`, `Tracking & Routing`), drag-and-drop DSP ordering, inline audio preview tester, visual geo-routing builder, autosave drafts, and a sticky device-framed live preview stage.

## Public Fan Pages (do not)

- Never import `spectrum2.css` onto `LinkLayout.astro` or public `/:slug` fan pages.
- No Linkbeam wordmark, footer, or “powered by” on fan pages.
- Fan page palette comes strictly from track artwork via `parseTrackPalette()`.

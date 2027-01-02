-- Phase 1-4: Rollups, composite indexes, deep legal audio/handoff/geo telemetry,
-- first-party superfan graph, native OAuth pre-saves, multi-network CAPI, and DSP stream loop.

-- 1. Enriched metric_events telemetry (100% legal edge + first-party engagement signals)
ALTER TABLE metric_events ADD COLUMN metro_code TEXT NOT NULL DEFAULT '';
ALTER TABLE metric_events ADD COLUMN latitude REAL;
ALTER TABLE metric_events ADD COLUMN longitude REAL;
ALTER TABLE metric_events ADD COLUMN dwell_ms INTEGER NOT NULL DEFAULT 0;
ALTER TABLE metric_events ADD COLUMN audio_ms INTEGER NOT NULL DEFAULT 0;
ALTER TABLE metric_events ADD COLUMN audio_played INTEGER NOT NULL DEFAULT 0;
ALTER TABLE metric_events ADD COLUMN handoff_status TEXT NOT NULL DEFAULT '';
ALTER TABLE metric_events ADD COLUMN intent_score INTEGER NOT NULL DEFAULT 0;
ALTER TABLE metric_events ADD COLUMN traffic_quality TEXT NOT NULL DEFAULT 'clean';
ALTER TABLE metric_events ADD COLUMN client_tz TEXT NOT NULL DEFAULT '';
ALTER TABLE metric_events ADD COLUMN tcp_rtt INTEGER NOT NULL DEFAULT 0;
ALTER TABLE metric_events ADD COLUMN click_network TEXT NOT NULL DEFAULT '';
ALTER TABLE metric_events ADD COLUMN click_id_hash TEXT NOT NULL DEFAULT '';
ALTER TABLE metric_events ADD COLUMN in_app_browser INTEGER NOT NULL DEFAULT 0;

-- 2. Link capabilities: audio preview hook, geo routing rules, native OAuth pre-save
ALTER TABLE links ADD COLUMN preview_audio_url TEXT;
ALTER TABLE links ADD COLUMN geo_routing_json TEXT;
ALTER TABLE links ADD COLUMN oauth_presave_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE links ADD COLUMN spotify_track_uri TEXT;

-- 3. Multi-network CAPI observability (meta | tiktok | google)
ALTER TABLE capi_log ADD COLUMN network TEXT NOT NULL DEFAULT 'meta';

-- 4. Composite indexes eliminating full-table scans on metric_events
CREATE INDEX IF NOT EXISTS idx_metric_events_link_day_geo
  ON metric_events (link_id, day, country, city);

CREATE INDEX IF NOT EXISTS idx_metric_events_link_created
  ON metric_events (link_id, created_at);

CREATE INDEX IF NOT EXISTS idx_metric_events_visitor_link
  ON metric_events (visitor_hash, link_id, day);

CREATE INDEX IF NOT EXISTS idx_metric_events_quality
  ON metric_events (link_id, day, traffic_quality, kind);

CREATE INDEX IF NOT EXISTS idx_capi_log_network_created
  ON capi_log (link_id, network, created_at DESC);

-- 5. Pre-aggregated rollup tables for sub-10ms dashboard queries
CREATE TABLE IF NOT EXISTS rollup_hourly (
  link_id TEXT NOT NULL,
  hour_bucket TEXT NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  clicks INTEGER NOT NULL DEFAULT 0,
  presaves INTEGER NOT NULL DEFAULT 0,
  audio_plays INTEGER NOT NULL DEFAULT 0,
  app_handoffs INTEGER NOT NULL DEFAULT 0,
  intent_sum INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (link_id, hour_bucket)
);

CREATE INDEX IF NOT EXISTS idx_rollup_hourly_bucket
  ON rollup_hourly (hour_bucket);

CREATE TABLE IF NOT EXISTS rollup_geo_daily (
  link_id TEXT NOT NULL,
  day TEXT NOT NULL,
  country TEXT NOT NULL DEFAULT '',
  region TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  metro_code TEXT NOT NULL DEFAULT '',
  latitude REAL,
  longitude REAL,
  platform TEXT NOT NULL DEFAULT '',
  views INTEGER NOT NULL DEFAULT 0,
  clicks INTEGER NOT NULL DEFAULT 0,
  presaves INTEGER NOT NULL DEFAULT 0,
  audio_plays INTEGER NOT NULL DEFAULT 0,
  app_handoffs INTEGER NOT NULL DEFAULT 0,
  intent_sum INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (link_id, day, country, region, city, platform)
);

CREATE INDEX IF NOT EXISTS idx_rollup_geo_daily_country
  ON rollup_geo_daily (link_id, day, country);

CREATE INDEX IF NOT EXISTS idx_rollup_geo_daily_global
  ON rollup_geo_daily (day, country, city);

-- 6. First-party cross-release superfan graph
CREATE TABLE IF NOT EXISTS visitors (
  visitor_hash TEXT PRIMARY KEY,
  first_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  first_link_id TEXT NOT NULL DEFAULT '',
  last_link_id TEXT NOT NULL DEFAULT '',
  releases_count INTEGER NOT NULL DEFAULT 1,
  total_views INTEGER NOT NULL DEFAULT 0,
  total_clicks INTEGER NOT NULL DEFAULT 0,
  total_audio_plays INTEGER NOT NULL DEFAULT 0,
  preferred_dsp TEXT NOT NULL DEFAULT '',
  last_country TEXT NOT NULL DEFAULT '',
  last_city TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS visitor_releases (
  visitor_hash TEXT NOT NULL,
  link_id TEXT NOT NULL,
  first_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  taps INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (visitor_hash, link_id)
);

CREATE INDEX IF NOT EXISTS idx_visitor_releases_link
  ON visitor_releases (link_id);

-- 7. Native user-consented OAuth pre-save authorizations
CREATE TABLE IF NOT EXISTS presave_authorizations (
  id TEXT PRIMARY KEY,
  link_id TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'spotify',
  provider_user_hash TEXT NOT NULL,
  email_hash TEXT NOT NULL DEFAULT '',
  account_country TEXT NOT NULL DEFAULT '',
  product_tier TEXT NOT NULL DEFAULT 'unknown',
  access_token_enc TEXT NOT NULL DEFAULT '',
  refresh_token_enc TEXT NOT NULL DEFAULT '',
  token_expires_at TEXT,
  saved_at TEXT,
  status TEXT NOT NULL DEFAULT 'authorized',
  visitor_hash TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (link_id, provider, provider_user_hash)
);

CREATE INDEX IF NOT EXISTS idx_presave_auth_status_link
  ON presave_authorizations (status, link_id);

-- 8. Closed-loop DSP stream & royalty reports (joined by ISRC / release_key + country/city)
CREATE TABLE IF NOT EXISTS dsp_stream_reports (
  id TEXT PRIMARY KEY,
  day TEXT NOT NULL,
  isrc TEXT NOT NULL DEFAULT '',
  upc TEXT NOT NULL DEFAULT '',
  release_key TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT 'spotify',
  streams INTEGER NOT NULL DEFAULT 0,
  saves INTEGER NOT NULL DEFAULT 0,
  listeners INTEGER NOT NULL DEFAULT 0,
  estimated_revenue_usd REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (day, isrc, country, city, platform)
);

CREATE INDEX IF NOT EXISTS idx_dsp_stream_reports_isrc_day
  ON dsp_stream_reports (isrc, day);

CREATE INDEX IF NOT EXISTS idx_dsp_stream_reports_geo
  ON dsp_stream_reports (day, country, city);

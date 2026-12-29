-- P0 click ledger deduplication & qualification + P1 waterfall/label bridge + DLQ archive.

ALTER TABLE metric_events ADD COLUMN event_id TEXT NOT NULL DEFAULT '';
ALTER TABLE metric_events ADD COLUMN qualified INTEGER NOT NULL DEFAULT 1;
ALTER TABLE metric_events ADD COLUMN taps INTEGER NOT NULL DEFAULT 1;

CREATE UNIQUE INDEX IF NOT EXISTS idx_metric_events_dedup
  ON metric_events (link_id, kind, event_id)
  WHERE event_id != '';

CREATE INDEX IF NOT EXISTS idx_metric_events_qualified
  ON metric_events (link_id, kind, qualified, day);

-- Preserve historical clicks/presaves without JS screen telemetry as unqualified
-- so existing bot/crawler traffic no longer pollutes qualified analytics.
UPDATE metric_events
SET qualified = 0
WHERE kind IN ('click', 'presave') AND screen_resolution = '';

-- Per-link release metadata so multiple waterfall UPCs sharing one track ISRC
-- keep independent release dates, presave/live transitions, and label linkage.
ALTER TABLE links ADD COLUMN release_key TEXT;
ALTER TABLE links ADD COLUMN upc TEXT;
ALTER TABLE links ADD COLUMN release_at TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_links_release_key
  ON links (release_key)
  WHERE release_key IS NOT NULL;

-- Durable DLQ archive so dead-lettered CAPI events are not silently dropped
-- after Cloudflare Queues' 4-day DLQ retention window.
CREATE TABLE IF NOT EXISTS capi_dlq (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  link_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 1,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_capi_dlq_created_at
  ON capi_dlq (created_at DESC);

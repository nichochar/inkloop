-- Pass 2: sources, sinks, rate limits.

-- 1 when the title was derived (filename, <title>, first H1) rather than given:
-- press may then replace it with a better one (TypesetResult.sourceTitle).
ALTER TABLE items ADD COLUMN title_derived INTEGER NOT NULL DEFAULT 0 CHECK (title_derived IN (0, 1));
-- The page an item was fetched from (URL source), for links in sinks.
ALTER TABLE items ADD COLUMN source_url TEXT;

-- Fixed-window request counters (per token, per IP). One row per bucket.
CREATE TABLE rate_limits (
  bucket       TEXT PRIMARY KEY,                -- e.g. tok:<id>:60s, ip:<addr>:60s
  window_start INTEGER NOT NULL,
  count        INTEGER NOT NULL
);
CREATE INDEX rate_limits_window ON rate_limits (window_start);

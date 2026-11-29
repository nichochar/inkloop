-- inkloop D1 schema (database `inkloop`, bound to inkloop-api and inkloop-sync).
-- Apply locally:  npm run db:migrate:local   (never --remote until Nicholas says so)

-- Per-agent bearer tokens. Only the SHA-256 of the token is stored (see
-- packages/shared/src/crypto.ts hashAgentToken). Scopes: "submit read:own".
CREATE TABLE tokens (
  id          TEXT PRIMARY KEY,           -- tok_<hex>, safe to log
  name        TEXT NOT NULL,              -- agent / repo label
  token_hash  TEXT NOT NULL UNIQUE,
  scopes      TEXT NOT NULL DEFAULT 'submit read:own',
  created_at  INTEGER NOT NULL,           -- unix ms
  expires_at  INTEGER,                    -- unix ms; default 90 days at mint
  revoked_at  INTEGER
);

CREATE TABLE tickets (
  id               TEXT PRIMARY KEY,      -- tkt_<hex>
  token_id         TEXT NOT NULL REFERENCES tokens(id),
  title            TEXT NOT NULL,
  status           TEXT NOT NULL,         -- queued|typeset|on_device|reviewed|failed
  source_json      TEXT,                  -- agent-provided {repo, pr, branch, ...}
  md_sha256        TEXT NOT NULL,
  md_bytes         INTEGER NOT NULL,
  doc_id           TEXT UNIQUE,           -- 6 hex, assigned by sync before typesetting
  revision         INTEGER NOT NULL DEFAULT 1,
  pdf_name         TEXT,
  dropbox_pdf_path TEXT,                  -- set once delivered (not in shadow mode)
  attempts         INTEGER NOT NULL DEFAULT 0,
  error            TEXT,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);
CREATE INDEX tickets_token_created ON tickets(token_id, created_at);
CREATE INDEX tickets_status ON tickets(status, updated_at);

-- inkloop.review.v1 manifests. review_id = <doc_id>-r<rev>-<ts>.
CREATE TABLE reviews (
  review_id        TEXT PRIMARY KEY,
  ticket_id        TEXT REFERENCES tickets(id), -- NULL for hand-pushed plans (no agent sees them)
  doc_id           TEXT,
  revision         INTEGER,
  event            TEXT,                  -- review.draft | review.submitted
  verdict          TEXT,
  mark_sha256      TEXT,
  summary_markdown TEXT NOT NULL,
  manifest_json    TEXT NOT NULL,
  r2_prefix        TEXT NOT NULL,         -- reviews/<review_id>/
  shadow           INTEGER NOT NULL DEFAULT 0,
  created_at       INTEGER NOT NULL
);
CREATE INDEX reviews_ticket ON reviews(ticket_id, created_at);
CREATE INDEX reviews_doc ON reviews(doc_id, created_at);

-- Fixed-window rate limit counters (per token and per IP).
CREATE TABLE rate_limits (
  bucket        TEXT PRIMARY KEY,         -- e.g. tok:<id>:60s, ip:<addr>:60s
  window_start  INTEGER NOT NULL,
  count         INTEGER NOT NULL
);

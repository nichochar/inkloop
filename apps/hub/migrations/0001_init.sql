-- inkloop-hub D1 schema. All timestamps are unix milliseconds.
-- Apply locally: npm run db:migrate:local -w @inkloop/hub

-- Bearer tokens. Only a SHA-256 of the token string is stored (src/lib/crypto.ts hashToken).
CREATE TABLE tokens (
  id           TEXT PRIMARY KEY,                -- tok_<hex>, safe to log
  name         TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,
  scopes       TEXT NOT NULL,                   -- space-separated subset of: submit read device admin
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER,
  revoked_at   INTEGER,
  last_used_at INTEGER
);

CREATE TABLE items (
  id              TEXT PRIMARY KEY,             -- itm_<hex>
  doc_id          TEXT NOT NULL UNIQUE CHECK (length(doc_id) = 6),
  title           TEXT NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('plan', 'explainer', 'diff', 'questionnaire', 'article', 'email', 'document')),
  profile         TEXT NOT NULL CHECK (profile IN ('review', 'read')),
  status          TEXT NOT NULL CHECK (status IN ('received', 'rendered', 'delivered', 'annotating', 'done', 'reviewed', 'failed', 'cancelled')),
  revision        INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  thread_key      TEXT,
  source          TEXT NOT NULL,                -- api | email | inbox | url ...
  source_label    TEXT,
  content_type    TEXT NOT NULL CHECK (content_type IN ('markdown', 'html', 'pdf', 'text')),
  reply_to        TEXT NOT NULL DEFAULT '[]',   -- JSON array of sink names
  context         TEXT,                         -- JSON, returned untouched in the review
  owner_token_id  TEXT,                         -- NULL for the bootstrap admin and non-API sources
  device_filename TEXT,
  delivered_via   TEXT CHECK (delivered_via IN ('dropbox', 'plugin')),
  pages           INTEGER,
  review_id       TEXT,                         -- latest ready review
  error           TEXT,
  attempts        INTEGER NOT NULL DEFAULT 0,   -- delivery attempts of the current step
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL              -- bumped on every transition and retry (cron uses it)
);
CREATE INDEX items_owner_created ON items (owner_token_id, created_at DESC);
CREATE INDEX items_created ON items (created_at DESC);
CREATE INDEX items_status_updated ON items (status, updated_at);
CREATE INDEX items_thread ON items (thread_key, revision) WHERE thread_key IS NOT NULL;

-- One row per distinct .mark content seen for an item.
CREATE TABLE ink (
  item_id        TEXT NOT NULL REFERENCES items (id),
  sha256         TEXT NOT NULL,
  bytes          INTEGER NOT NULL,
  via            TEXT NOT NULL CHECK (via IN ('dropbox', 'plugin')),
  device_path    TEXT,
  device_rev     TEXT,
  state          TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'empty', 'ink', 'done', 'failed')),
  pages_with_ink TEXT,                          -- JSON array
  force_done_via TEXT CHECK (force_done_via IN ('plugin', 'api')),
  error          TEXT,
  observed_at    INTEGER NOT NULL,
  inspected_at   INTEGER,
  PRIMARY KEY (item_id, sha256)
);
CREATE INDEX ink_item_observed ON ink (item_id, observed_at DESC);
CREATE INDEX ink_state_observed ON ink (state, observed_at);
CREATE INDEX ink_item_rev ON ink (item_id, device_rev) WHERE device_rev IS NOT NULL;

CREATE TABLE reviews (
  id           TEXT PRIMARY KEY,                -- rev_<hex>
  item_id      TEXT NOT NULL REFERENCES items (id),
  mark_sha256  TEXT NOT NULL,
  done_via     TEXT NOT NULL CHECK (done_via IN ('done_box', 'plugin', 'api')),
  state        TEXT NOT NULL CHECK (state IN ('pending', 'ready', 'failed')),
  error        TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  UNIQUE (item_id, mark_sha256)
);
CREATE INDEX reviews_item_created ON reviews (item_id, created_at DESC);
CREATE INDEX reviews_state_updated ON reviews (state, updated_at);

-- One row per (review, sink). Pull is always available and has no row.
CREATE TABLE deliveries (
  id          TEXT PRIMARY KEY,                 -- dlv_<hex>; also the webhook-id
  item_id     TEXT NOT NULL REFERENCES items (id),
  review_id   TEXT NOT NULL REFERENCES reviews (id),
  sink        TEXT NOT NULL,
  state       TEXT NOT NULL CHECK (state IN ('pending', 'sent', 'failed')),
  attempts    INTEGER NOT NULL DEFAULT 0,
  receipt     TEXT,                             -- JSON from the sink
  error       TEXT,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  UNIQUE (review_id, sink)
);
CREATE INDEX deliveries_item ON deliveries (item_id, created_at);
CREATE INDEX deliveries_state_updated ON deliveries (state, updated_at);

-- Dedupe of inbound requests: (source, external id) -> item.
CREATE TABLE inbound (
  source       TEXT NOT NULL,                   -- api (external_id = <token id>:<Idempotency-Key>), email, inbox, url
  external_id  TEXT NOT NULL,
  item_id      TEXT NOT NULL REFERENCES items (id),
  request_hash TEXT,                            -- detects a reused key with a different body
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (source, external_id)
);

-- Small state: cursors, last poll results.
CREATE TABLE kv (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Append-only audit trail per item.
CREATE TABLE events (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id TEXT NOT NULL,
  at      INTEGER NOT NULL,
  type    TEXT NOT NULL,
  detail  TEXT
);
CREATE INDEX events_item ON events (item_id, id);

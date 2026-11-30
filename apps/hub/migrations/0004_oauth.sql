-- Pass 5: the hub as its own OAuth 2.1 authorization server, for the MCP
-- endpoint (/mcp) and `inkloop login` in a browser. Only SHA-256 hashes of
-- codes and tokens are stored (src/lib/crypto.ts hashToken), as for `tokens`.

-- Access tokens issued through OAuth are ordinary `tokens` rows (one hour), so
-- every existing check (hash lookup, expiry, revocation, scopes, rate limits)
-- applies to them unchanged. The new columns are NULL / 0 for minted tokens.
ALTER TABLE tokens ADD COLUMN sees_all INTEGER NOT NULL DEFAULT 0 CHECK (sees_all IN (0, 1)); -- 1: sees every item, not only its own
ALTER TABLE tokens ADD COLUMN resource TEXT;   -- RFC 8707 audience (<base>/mcp or <base>); NULL: any hub API
ALTER TABLE tokens ADD COLUMN client_id TEXT;  -- OAuth client holding it
ALTER TABLE tokens ADD COLUMN grant_id TEXT;   -- oauth_grants.id; revoking the grant revokes it
CREATE INDEX tokens_grant ON tokens (grant_id) WHERE grant_id IS NOT NULL;

-- Clients: registered dynamically (RFC 7591, kind 'dcr') or described by a
-- Client ID Metadata Document fetched from client_id (kind 'cimd', cached).
CREATE TABLE oauth_clients (
  client_id     TEXT PRIMARY KEY,               -- cli_<hex> (dcr) or the https URL of the metadata document (cimd)
  kind          TEXT NOT NULL CHECK (kind IN ('dcr', 'cimd')),
  client_name   TEXT NOT NULL,
  client_uri    TEXT,
  redirect_uris TEXT NOT NULL,                  -- JSON array, matched exactly (loopback: any port)
  created_at    INTEGER NOT NULL,
  expires_at    INTEGER,                        -- cimd: refetch after this
  approved_at   INTEGER                         -- last owner approval
);

-- One row per owner approval. Tokens and refresh tokens belong to a grant;
-- revoking it (reuse detection, logout, admin) revokes all of them.
CREATE TABLE oauth_grants (
  id             TEXT PRIMARY KEY,              -- grt_<hex>
  client_id      TEXT NOT NULL,
  scope          TEXT NOT NULL,                 -- space-separated: submit read
  resource       TEXT NOT NULL,
  created_at     INTEGER NOT NULL,
  last_used_at   INTEGER,
  revoked_at     INTEGER,
  revoked_reason TEXT
);
CREATE INDEX oauth_grants_client ON oauth_grants (client_id);

-- Authorization codes: single use, two minutes. Redeeming one twice revokes
-- the grant the first redemption created.
CREATE TABLE oauth_codes (
  code_hash      TEXT PRIMARY KEY,
  grant_id       TEXT NOT NULL,                 -- the grant created when it is redeemed
  client_id      TEXT NOT NULL,
  redirect_uri   TEXT NOT NULL,
  code_challenge TEXT NOT NULL,                 -- PKCE S256
  scope          TEXT NOT NULL,
  resource       TEXT NOT NULL,
  created_at     INTEGER NOT NULL,
  expires_at     INTEGER NOT NULL,
  used_at        INTEGER
);

-- Refresh tokens rotate on every use. Presenting a used one revokes the grant.
CREATE TABLE oauth_refresh_tokens (
  token_hash TEXT PRIMARY KEY,
  grant_id   TEXT NOT NULL,
  client_id  TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at    INTEGER,
  revoked_at INTEGER
);
CREATE INDEX oauth_refresh_grant ON oauth_refresh_tokens (grant_id);

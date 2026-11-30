import { newTokenId } from "@inkloop/core";
import type { Hub } from "../context.ts";
import { b64url, generateToken, hashToken, sha256 } from "../lib/crypto.ts";
import { OAUTH_SCOPES } from "./resources.ts";

/**
 * Codes, grants and tokens. Access tokens are ordinary `tokens` rows (`ilk_`,
 * one hour, `sees_all`, bound to a resource), so the API's existing checks
 * apply to them. Refresh tokens (`ilr_`) and codes (`ilc_`) live in their own
 * tables and can never be used as bearer tokens.
 */

export const CODE_TTL_MS = 2 * 60_000;
export const ACCESS_TTL_MS = 60 * 60_000;
export const REFRESH_TTL_MS = 30 * 86_400_000;
export const REFRESH_PREFIX = "ilr_";
export const CODE_PREFIX = "ilc_";

function randomSecret(prefix: string): string {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return prefix + b64url(b);
}

export function newGrantId(): string {
  const b = new Uint8Array(12);
  crypto.getRandomValues(b);
  return "grt_" + [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** Requested scope string -> granted scopes: the known ones asked for, or all of them when none are. */
export function grantScopes(requested: string | null): string {
  const asked = (requested ?? "").split(" ").filter(Boolean);
  const known = OAUTH_SCOPES.filter((s) => asked.includes(s));
  return (known.length ? known : [...OAUTH_SCOPES]).join(" ");
}

/** PKCE S256 (RFC 7636): BASE64URL(SHA256(verifier)) == challenge. */
export async function pkceMatches(verifier: string, challenge: string): Promise<boolean> {
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false;
  return b64url(await sha256(verifier)) === challenge;
}

export const PKCE_CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;

export interface CodeInput {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  scope: string;
  resource: string;
}

export async function createCode(hub: Hub, input: CodeInput): Promise<string> {
  const code = randomSecret(CODE_PREFIX);
  const now = hub.now();
  await hub.env.DB.batch([
    hub.env.DB.prepare(
      `INSERT INTO oauth_codes (code_hash, grant_id, client_id, redirect_uri, code_challenge, scope, resource, created_at, expires_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
    ).bind(await hashToken(code), newGrantId(), input.clientId, input.redirectUri, input.codeChallenge, input.scope, input.resource, now, now + CODE_TTL_MS),
    hub.env.DB.prepare(`UPDATE oauth_clients SET approved_at = ?1 WHERE client_id = ?2`).bind(now, input.clientId),
  ]);
  return code;
}

export interface CodeRow {
  code_hash: string;
  grant_id: string;
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  scope: string;
  resource: string;
  expires_at: number;
  used_at: number | null;
}

/**
 * Mark a code used and return it; null when it is unknown. A code that was
 * already used comes back with `reused: true` (the caller revokes its grant).
 */
export async function consumeCode(hub: Hub, code: string): Promise<{ row: CodeRow; reused: boolean } | null> {
  if (!code.startsWith(CODE_PREFIX) || code.length > 100) return null;
  const hash = await hashToken(code);
  const row = await hub.env.DB.prepare(`UPDATE oauth_codes SET used_at = ?1 WHERE code_hash = ?2 AND used_at IS NULL RETURNING *`)
    .bind(hub.now(), hash)
    .first<CodeRow>();
  if (row) return { row, reused: false };
  const used = await hub.env.DB.prepare(`SELECT * FROM oauth_codes WHERE code_hash = ?1`).bind(hash).first<CodeRow>();
  return used ? { row: used, reused: true } : null;
}

export interface Grant {
  id: string;
  client_id: string;
  scope: string;
  resource: string;
  revoked_at: number | null;
}

export interface IssuedTokens {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}

/** A fresh access token (`scope` may be narrower than the grant's) and refresh token for a grant. */
export async function issueTokens(hub: Hub, grant: Grant, clientName: string, scope: string, createGrant = false): Promise<IssuedTokens> {
  const db = hub.env.DB;
  const now = hub.now();
  const access = generateToken();
  const refresh = randomSecret(REFRESH_PREFIX);
  const stmts: D1PreparedStatement[] = [];
  if (createGrant) {
    stmts.push(
      db.prepare(`INSERT INTO oauth_grants (id, client_id, scope, resource, created_at, last_used_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)`).bind(grant.id, grant.client_id, grant.scope, grant.resource, now),
    );
  } else {
    stmts.push(db.prepare(`UPDATE oauth_grants SET last_used_at = ?1 WHERE id = ?2`).bind(now, grant.id));
  }
  stmts.push(
    db
      .prepare(
        `INSERT INTO tokens (id, name, token_hash, scopes, created_at, expires_at, sees_all, resource, client_id, grant_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?8, ?9)`,
      )
      .bind(newTokenId(), `oauth: ${clientName}`.slice(0, 100), await hashToken(access), scope, now, now + ACCESS_TTL_MS, grant.resource, grant.client_id, grant.id),
    db
      .prepare(`INSERT INTO oauth_refresh_tokens (token_hash, grant_id, client_id, created_at, expires_at) VALUES (?1, ?2, ?3, ?4, ?5)`)
      .bind(await hashToken(refresh), grant.id, grant.client_id, now, now + REFRESH_TTL_MS),
  );
  await db.batch(stmts);
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_MS / 1000, refresh_token: refresh, scope };
}

export interface RefreshRow {
  token_hash: string;
  grant_id: string;
  client_id: string;
  expires_at: number;
  used_at: number | null;
  revoked_at: number | null;
}

/**
 * Rotate: mark a live refresh token used and return it. A token that was
 * already used comes back with `reused: true` (the caller revokes the grant).
 * Unknown, revoked or expired: null.
 */
export async function consumeRefresh(hub: Hub, token: string): Promise<{ row: RefreshRow; reused: boolean } | null> {
  if (!token.startsWith(REFRESH_PREFIX) || token.length > 100) return null;
  const hash = await hashToken(token);
  const now = hub.now();
  const row = await hub.env.DB.prepare(
    `UPDATE oauth_refresh_tokens SET used_at = ?1 WHERE token_hash = ?2 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?1 RETURNING *`,
  )
    .bind(now, hash)
    .first<RefreshRow>();
  if (row) return { row, reused: false };
  const old = await hub.env.DB.prepare(`SELECT * FROM oauth_refresh_tokens WHERE token_hash = ?1`).bind(hash).first<RefreshRow>();
  if (old && old.used_at !== null && old.revoked_at === null) return { row: old, reused: true };
  return null;
}

export function getGrant(hub: Hub, id: string): Promise<Grant | null> {
  return hub.env.DB.prepare(`SELECT id, client_id, scope, resource, revoked_at FROM oauth_grants WHERE id = ?1`).bind(id).first<Grant>();
}

/** Revoke a grant with every access and refresh token issued under it. */
export async function revokeGrant(hub: Hub, grantId: string, reason: string): Promise<boolean> {
  const db = hub.env.DB;
  const now = hub.now();
  const [g] = await db.batch([
    db.prepare(`UPDATE oauth_grants SET revoked_at = ?1, revoked_reason = ?2 WHERE id = ?3 AND revoked_at IS NULL`).bind(now, reason, grantId),
    db.prepare(`UPDATE tokens SET revoked_at = ?1 WHERE grant_id = ?2 AND revoked_at IS NULL`).bind(now, grantId),
    db.prepare(`UPDATE oauth_refresh_tokens SET revoked_at = ?1 WHERE grant_id = ?2 AND revoked_at IS NULL`).bind(now, grantId),
  ]);
  if ((g?.meta.changes ?? 0) > 0) console.log(JSON.stringify({ msg: "oauth grant revoked", grant: grantId, reason }));
  return (g?.meta.changes ?? 0) > 0;
}

/** Cron: drop rows that can no longer be used or tell anything. */
export async function oauthCleanup(hub: Hub): Promise<void> {
  const db = hub.env.DB;
  const now = hub.now();
  const day = 86_400_000;
  await db.batch([
    db.prepare(`DELETE FROM oauth_codes WHERE expires_at < ?1`).bind(now - day),
    db.prepare(`DELETE FROM oauth_refresh_tokens WHERE expires_at < ?1`).bind(now),
    db.prepare(`DELETE FROM tokens WHERE grant_id IS NOT NULL AND expires_at < ?1`).bind(now - 7 * day),
    // Clients nobody ever approved: anyone can register one, or make the hub cache a metadata document.
    db.prepare(`DELETE FROM oauth_clients WHERE approved_at IS NULL AND created_at < ?1`).bind(now - day),
  ]);
}

import type { Hub } from "../context.ts";

/**
 * Identifiers for OAuth (RFC 8414, RFC 8707, RFC 9728). All derive from
 * `public_base_url`, never from the request's Host header.
 */

/** The authorization server's issuer: the hub's origin (plus path, if any). */
export const issuer = (hub: Hub) => hub.config.public_base_url;

/** The HTTP API (`/v1/*`), and the audience of tokens `inkloop login` gets. Canonical form. */
export const apiResource = (hub: Hub) => canonicalResource(hub.config.public_base_url) ?? hub.config.public_base_url;

/** The MCP endpoint, and the audience of tokens issued for it. Canonical form. */
export const mcpResource = (hub: Hub) => `${apiResource(hub)}/mcp`;

/** RFC 9728 metadata for the MCP endpoint (path-inserted well-known URI). */
export const mcpResourceMetadataUrl = (hub: Hub) => {
  const u = new URL(hub.config.public_base_url);
  const path = u.pathname.replace(/\/+$/, "");
  return `${u.origin}/.well-known/oauth-protected-resource${path}/mcp`;
};

/**
 * Canonical form of a `resource` parameter for comparison: lowercase scheme and
 * host (RFC 8707 asks servers to accept either case), no trailing slash, no
 * fragment. Returns null when it is not an absolute http(s) URI.
 */
export function canonicalResource(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if ((u.protocol !== "https:" && u.protocol !== "http:") || raw.includes("#")) return null;
  return `${u.origin}${u.pathname.replace(/\/+$/, "")}${u.search}`;
}

/** The resources tokens can be issued for. */
export function knownResources(hub: Hub): string[] {
  return [mcpResource(hub), apiResource(hub)];
}

/** The scopes an OAuth client may receive. `device` and `admin` are never issued this way. */
export const OAUTH_SCOPES = ["submit", "read"] as const;

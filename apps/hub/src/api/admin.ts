import { newTokenId } from "@inkloop/core";
import { z } from "zod";
import { generateToken, hashToken, verifyDropboxSignature } from "../lib/crypto.ts";
import { HttpError, json, readBodyCapped, readJson, text, type Params } from "../lib/http.ts";
import { pollJobs } from "../pipeline/cron.ts";
import { enqueue } from "../pipeline/jobs.ts";
import { clientIp, hit, LIMITS } from "./limits.ts";
import { authenticate, SCOPES } from "./auth.ts";
import type { ApiCtx } from "./index.ts";

const CreateToken = z.object({
  name: z.string().min(1).max(100),
  scopes: z.array(z.enum(SCOPES)).min(1),
  expires_in_days: z.number().int().positive().max(3650).optional(),
});

/** Mint a token. The secret is returned once; only its hash is stored. */
export async function createToken(req: Request, _params: Params, ctx: ApiCtx): Promise<Response> {
  await authenticate(req, ctx.hub, ["admin"], ctx.exec);
  const parsed = CreateToken.safeParse(await readJson(req, 4096));
  if (!parsed.success) {
    throw new HttpError(400, "invalid_request", "body must be {name, scopes[], expires_in_days?}", {
      issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
  }
  const { name, scopes, expires_in_days } = parsed.data;
  const token = generateToken();
  const id = newTokenId();
  const now = ctx.hub.now();
  const expiresAt = expires_in_days ? now + expires_in_days * 86_400_000 : null;
  const uniqueScopes = [...new Set(scopes)];
  await ctx.hub.env.DB.prepare(`INSERT INTO tokens (id, name, token_hash, scopes, created_at, expires_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)`)
    .bind(id, name, await hashToken(token), uniqueScopes.join(" "), now, expiresAt)
    .run();
  return json(
    { id, token, name, scopes: uniqueScopes, expires_at: expiresAt ? new Date(expiresAt).toISOString() : null },
    201,
  );
}

export async function revokeToken(req: Request, params: Params, ctx: ApiCtx): Promise<Response> {
  await authenticate(req, ctx.hub, ["admin"], ctx.exec);
  const res = await ctx.hub.env.DB.prepare(`UPDATE tokens SET revoked_at = ?1 WHERE id = ?2 AND revoked_at IS NULL`)
    .bind(ctx.hub.now(), params.id!)
    .run();
  if (res.meta.changes === 0) throw new HttpError(404, "not_found", `no active token ${params.id}`);
  return json({ id: params.id, revoked: true });
}

/** Dropbox webhook verification: echo the challenge as plain text. */
export async function dropboxChallenge(req: Request): Promise<Response> {
  const challenge = new URL(req.url).searchParams.get("challenge");
  if (!challenge || challenge.length > 1000) throw new HttpError(400, "invalid_request", "missing challenge");
  return text(challenge, 200, "text/plain");
}

/** A doorbell: the body is not trusted for content, it only triggers a poll. */
export async function dropboxHook(req: Request, _params: Params, ctx: ApiCtx): Promise<Response> {
  const { hub } = ctx;
  await hit(hub, `hook:${clientIp(req)}`, LIMITS.webhookPerIpPerMinute, 60_000);
  const body = await readBodyCapped(req, 64 * 1024);
  const secret = hub.env.DROPBOX_APP_SECRET;
  if (!secret && !hub.config.dropbox_webhook.allow_unsigned) {
    throw new HttpError(403, "webhook_disabled", "set DROPBOX_APP_SECRET to accept Dropbox webhooks (the cron poll still runs)");
  }
  if (secret && !(await verifyDropboxSignature(secret, body, req.headers.get("x-dropbox-signature")))) {
    throw new HttpError(403, "bad_signature", "X-Dropbox-Signature does not match");
  }
  await enqueue(hub, { type: "device.poll" }, ...pollJobs(true));
  return json({ ok: true });
}

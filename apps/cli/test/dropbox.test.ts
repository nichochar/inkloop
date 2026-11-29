import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { authorizeUrl, pkcePair, secretsPath, TOKEN_URL } from "../src/commands/dropbox.ts";
import { cli, makeIo } from "./helpers.ts";

const REFRESH = "sl.r.REFRESH-TOKEN-never-printed";

interface Call {
  url: string;
  form: URLSearchParams;
}

/** A stand-in for api.dropboxapi.com/oauth2/token that checks the PKCE verifier against the challenge in the URL. */
function fakeDropbox(reply?: { status: number; body: unknown }) {
  const calls: Call[] = [];
  let challenge = "";
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const form = new URLSearchParams(String(init?.body));
    calls.push({ url: String(input), form });
    if (reply) return Response.json(reply.body, { status: reply.status });
    const ok = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url") === challenge && form.get("code") === "the-code";
    if (!ok) return Response.json({ error: "invalid_grant", error_description: "code doesn't exist or has expired" }, { status: 400 });
    return Response.json({
      access_token: "sl.short",
      token_type: "bearer",
      expires_in: 14400,
      refresh_token: REFRESH,
      scope: "account_info.read files.content.read files.content.write files.metadata.read",
      account_id: "dbid:x",
      uid: "1",
    });
  }) as typeof globalThis.fetch;
  const captureChallenge = (stderr: string) => {
    challenge = new URL(/https:\/\/www\.dropbox\.com\/oauth2\/authorize\S+/.exec(stderr)![0]).searchParams.get("code_challenge")!;
  };
  return { fetch, calls, captureChallenge };
}

async function setup(reply?: { status: number; body: unknown }) {
  const fake = fakeDropbox(reply);
  const io = await makeIo({ fetch: fake.fetch });
  // The challenge is only known once the URL is printed, before the code is read.
  io.readStdin = async () => {
    fake.captureChallenge(io.err);
    return new TextEncoder().encode("the-code\n");
  };
  return { io, fake };
}

describe("dropbox PKCE", () => {
  it("verifier is 43-128 URL-safe chars; challenge is its base64url SHA-256", () => {
    const { verifier, challenge } = pkcePair();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    expect(challenge).toBe(createHash("sha256").update(verifier).digest("base64url"));
  });

  it("authorize URL carries the documented parameters", () => {
    const u = new URL(authorizeUrl("abc123key", "CHAL"));
    expect(u.origin + u.pathname).toBe("https://www.dropbox.com/oauth2/authorize");
    expect(Object.fromEntries(u.searchParams)).toEqual({
      client_id: "abc123key",
      response_type: "code",
      code_challenge: "CHAL",
      code_challenge_method: "S256",
      token_access_type: "offline",
      scope: "files.metadata.read files.content.read files.content.write",
    });
  });
});

describe("inkloop dropbox-auth", () => {
  it("exchanges the code, writes the secrets file 0600, and never prints the token", async () => {
    const { io, fake } = await setup();
    const dir = join(io.env.XDG_CONFIG_HOME!, "inkloop");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "dropbox.secrets"), "OLD");
    await writeFile(join(dir, "config.toml"), "old = 1");

    expect(await cli(io, "dropbox-auth", "--app-key", "abc123key")).toBe(0);
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]!.url).toBe(TOKEN_URL);
    expect(Object.fromEntries(fake.calls[0]!.form)).toMatchObject({ grant_type: "authorization_code", code: "the-code", client_id: "abc123key" });
    expect(fake.calls[0]!.form.has("client_secret")).toBe(false);
    expect(fake.calls[0]!.form.has("redirect_uri")).toBe(false);

    const path = secretsPath(io);
    expect(await readFile(path, "utf8")).toBe(`DROPBOX_APP_KEY=abc123key\nDROPBOX_REFRESH_TOKEN=${REFRESH}\n`);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(io.out + io.err).not.toContain(REFRESH);
    expect(io.err).toContain('"Full Dropbox"');
    expect(io.err).toContain("Allow public clients (Implicit Grant & PKCE)");
    expect(io.out).toContain(`Saved the Dropbox app key and refresh token to ${path}`);
    expect(io.out).toContain(`sed -n 's/^DROPBOX_REFRESH_TOKEN=//p' '${path}' | npx wrangler secret put DROPBOX_REFRESH_TOKEN`);
    expect(await readFile(join(dir, "dropbox.secrets"), "utf8")).toBe("OLD");
    expect(await readFile(join(dir, "config.toml"), "utf8")).toBe("old = 1");
  });

  it("refuses to overwrite without --force, before asking for a code", async () => {
    const { io, fake } = await setup();
    const path = secretsPath(io);
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, "KEEP", { mode: 0o644 });
    expect(await cli(io, "dropbox-auth", "--app-key", "abc123key")).toBe(2);
    expect(io.err).toContain("already exists; pass --force");
    expect(fake.calls).toHaveLength(0);
    expect(await readFile(path, "utf8")).toBe("KEEP");

    expect(await cli(io, "dropbox-auth", "--app-key", "abc123key", "--force")).toBe(0);
    expect(await readFile(path, "utf8")).toContain(REFRESH);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  it("uses a hidden prompt on a terminal", async () => {
    const { io, fake } = await setup();
    io.stdinIsTTY = true;
    io.promptHidden = async (q) => {
      expect(q).toBe("Code: ");
      fake.captureChallenge(io.err);
      return "the-code";
    };
    expect(await cli(io, "dropbox-auth", "--app-key", "abc123key")).toBe(0);
  });

  it("reports Dropbox's refusal and writes nothing", async () => {
    const { io } = await setup({ status: 400, body: { error: "invalid_grant", error_description: "code doesn't exist or has expired" } });
    expect(await cli(io, "dropbox-auth", "--app-key", "abc123key")).toBe(1);
    expect(io.err).toContain("Dropbox refused the code (invalid_grant: code doesn't exist or has expired)");
    await expect(stat(secretsPath(io))).rejects.toThrow();
  });

  it("warns when the app did not grant the scopes", async () => {
    const { io } = await setup({ status: 200, body: { refresh_token: REFRESH, scope: "files.metadata.read" } });
    expect(await cli(io, "dropbox-auth", "--app-key", "abc123key")).toBe(0);
    expect(io.err).toContain("lacks files.content.read, files.content.write");
  });

  it("--dry-run prints the checklist and an example URL, writes nothing, calls nothing", async () => {
    const { io, fake } = await setup();
    expect(await cli(io, "dropbox-auth", "--app-key", "abc123key", "--dry-run")).toBe(0);
    expect(io.out).toContain("files.metadata.read, files.content.read, files.content.write");
    expect(io.out).toMatch(/https:\/\/www\.dropbox\.com\/oauth2\/authorize\?client_id=abc123key/);
    expect(fake.calls).toHaveLength(0);
    await expect(stat(secretsPath(io))).rejects.toThrow();
  });

  it("validates the app key", async () => {
    const io = await makeIo();
    expect(await cli(io, "dropbox-auth")).toBe(2);
    expect(await cli(io, "dropbox-auth", "--app-key", "sl.not/a key")).toBe(2);
  });
});

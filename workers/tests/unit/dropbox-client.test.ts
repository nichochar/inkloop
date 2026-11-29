// DropboxClient against the in-memory FakeDropbox (no network). Ports
// host/tests/test_dropbox_io.py (upload creates parents, never overwrites,
// allowlist refusals happen before any call) and adds auth + cursor cases.
import { describe, expect, it } from "vitest";
import { PathAllowlist, PathNotAllowed } from "@inkloop/shared";
import {
  apiArgHeader,
  CredentialsNotConfigured,
  CursorReset,
  DropboxClient,
  DropboxError,
  RemoteConflict,
} from "../../apps/sync/src/dropbox";
import { FakeDropbox } from "../support/fake-dropbox";

const CREDS = { appKey: "test-app-key", refreshToken: "test-refresh-token-placeholder" };

function client(fake: FakeDropbox, opts: { shadow?: boolean; allowlist?: PathAllowlist } = {}) {
  return new DropboxClient({ creds: CREDS, fetch: fake.fetch, shadow: opts.shadow ?? false, allowlist: opts.allowlist });
}

const MANIFEST = "/Inkloop/outbox/doc/rev/manifest.json";
const PARENTS = ["/Inkloop", "/Inkloop/outbox", "/Inkloop/outbox/doc", "/Inkloop/outbox/doc/rev"];
const creates = (f: FakeDropbox) => f.calls.filter((c) => c.endpoint === "files/create_folder_v2").map((c) => c.path);
const nonAuth = (f: FakeDropbox) => f.calls.filter((c) => c.endpoint !== "oauth2/token");

describe("auth", () => {
  it("refreshes with grant_type=refresh_token + client_id and no secret (PKCE), then caches", async () => {
    const fake = new FakeDropbox();
    fake.folder("/Supernote/Document");
    const c = client(fake);
    await c.getLatestCursor("/Supernote/Document");
    await c.getLatestCursor("/Supernote/Document");
    expect(fake.tokenRequests).toHaveLength(1);
    const form = fake.tokenRequests[0]!;
    expect(form.get("grant_type")).toBe("refresh_token");
    expect(form.get("client_id")).toBe("test-app-key");
    expect(form.has("client_secret")).toBe(false);
    expect(String(c)).not.toContain("test-refresh-token-placeholder");
  });

  it("re-refreshes once on 401", async () => {
    const fake = new FakeDropbox();
    fake.folder("/Supernote/Document");
    const c = client(fake);
    await c.getLatestCursor("/Supernote/Document");
    fake.validTokens.clear(); // access token expired server-side
    await c.getLatestCursor("/Supernote/Document");
    expect(fake.tokenRequests).toHaveLength(2);
  });

  it("without credentials fails before any network use", async () => {
    const fake = new FakeDropbox();
    const c = new DropboxClient({ creds: null, fetch: fake.fetch, shadow: false });
    await expect(c.listFolder("/Supernote/Document")).rejects.toBeInstanceOf(CredentialsNotConfigured);
    expect(fake.calls).toEqual([]);
  });

  it("a failed refresh never echoes the response", async () => {
    const fake = new FakeDropbox({ refreshToken: "something-else" });
    await expect(client(fake).getLatestCursor("/Inkloop")).rejects.toThrow(/token refresh failed \(HTTP 400\)$/);
  });
});

describe("upload (port of test_dropbox_io.py)", () => {
  it("creates missing parents then uploads", async () => {
    const fake = new FakeDropbox();
    const e = await client(fake).upload(MANIFEST, "{}");
    expect(creates(fake)).toEqual(PARENTS);
    expect(nonAuth(fake).at(-1)).toEqual({ endpoint: "files/upload", path: MANIFEST, mode: "add" });
    expect(e?.path).toBe(MANIFEST);
    expect(e?.size).toBe(2);
  });

  it("treats existing folders as success and caches them", async () => {
    const fake = new FakeDropbox();
    for (const p of PARENTS) fake.folder(p);
    const c = client(fake);
    await c.upload(MANIFEST, "{}");
    expect(creates(fake)).toEqual(PARENTS);
    fake.calls = [];
    await c.upload("/Inkloop/outbox/doc/rev/pages/p001.png", "png");
    expect(nonAuth(fake).map((x) => [x.endpoint, x.path])).toEqual([
      ["files/create_folder_v2", "/Inkloop/outbox/doc/rev/pages"],
      ["files/upload", "/Inkloop/outbox/doc/rev/pages/p001.png"],
    ]);
  });

  it("sources path creates parents", async () => {
    const fake = new FakeDropbox();
    await client(fake).upload("/Inkloop/sources/abc123.md", "# plan");
    expect(creates(fake)).toEqual(["/Inkloop", "/Inkloop/sources"]);
  });

  it("still refuses to overwrite", async () => {
    const fake = new FakeDropbox();
    fake.put("/Inkloop/outbox/x.md", "old");
    await expect(client(fake).upload("/Inkloop/outbox/x.md", "new")).rejects.toBeInstanceOf(RemoteConflict);
    expect(new TextDecoder().decode(fake.file("/Inkloop/outbox/x.md"))).toBe("old");
  });

  it("a file in the way of a parent folder raises before uploading", async () => {
    const fake = new FakeDropbox();
    fake.put("/Inkloop/outbox", "i am a file");
    await expect(client(fake).upload(MANIFEST, "{}")).rejects.toThrow(/file is in the way/);
    expect(fake.uploads()).toEqual([]);
  });

  it.each(["/Photos/x.json", "/x.json", "/Inkloop-evil/a/b.json", "/Inkloop/../Photos/x.json", "/Supernote2/a.json"])(
    "outside the allowlist %s raises without any call",
    async (bad) => {
      const fake = new FakeDropbox();
      await expect(client(fake).upload(bad, "x")).rejects.toBeInstanceOf(PathNotAllowed);
      expect(fake.calls).toEqual([]);
    },
  );

  it.each(["/Supernote/Document/Plans/a.pdf.mark", "/Supernote/Document/a.pdf", "/Supernote/Note/x.note", "/Inkloop/other/a"])(
    "write policy refuses %s without any call",
    async (bad) => {
      const fake = new FakeDropbox();
      await expect(client(fake).upload(bad, "x")).rejects.toBeInstanceOf(PathNotAllowed);
      expect(fake.calls).toEqual([]);
    },
  );

  it("Plans PDFs: no folders are created under /Supernote, mode add", async () => {
    const fake = new FakeDropbox();
    fake.folder("/Supernote/Document/Plans");
    await client(fake).upload("/Supernote/Document/Plans/2026-11-29--x--abc123.pdf", "%PDF");
    expect(creates(fake)).toEqual([]);
    expect(fake.uploads()).toEqual([{ endpoint: "files/upload", path: "/Supernote/Document/Plans/2026-11-29--x--abc123.pdf", mode: "add" }]);
  });

  it("shadow mode refuses /Supernote writes without any call", async () => {
    const fake = new FakeDropbox();
    await expect(client(fake, { shadow: true }).upload("/Supernote/Document/Plans/x.pdf", "%PDF")).rejects.toThrow(/shadow/);
    expect(fake.calls).toEqual([]);
  });

  it("parents above a narrower allowlist root are never created", async () => {
    const fake = new FakeDropbox();
    fake.folder("/Inkloop");
    await client(fake, { allowlist: new PathAllowlist(["/Inkloop/outbox"]) }).upload(MANIFEST, "{}");
    expect(creates(fake)).toEqual(PARENTS.slice(1));
  });
});

describe("reads", () => {
  it("never lists '/' or paths outside the allowlist", async () => {
    const fake = new FakeDropbox();
    const c = client(fake);
    for (const p of ["/", "", "/Photos", "/Supernote/../Photos"]) {
      await expect(c.listFolder(p, true)).rejects.toBeInstanceOf(PathNotAllowed);
      await expect(c.getLatestCursor(p)).rejects.toBeInstanceOf(PathNotAllowed);
      await expect(c.download(p + "/x")).rejects.toBeInstanceOf(PathNotAllowed);
    }
    await expect(c.listFolderContinue({ scope: "/Photos", recursive: true, cursor: "x" })).rejects.toBeInstanceOf(PathNotAllowed);
    expect(fake.calls).toEqual([]);
  });

  it("lists, pages through changes, downloads with metadata", async () => {
    const fake = new FakeDropbox();
    fake.put("/Supernote/Document/Plans/a.pdf", "%PDF-a");
    const c = client(fake);
    const cur = await c.getLatestCursor("/Supernote/Document", true);
    fake.pageSize = 1;
    fake.put("/Supernote/Document/Plans/a.pdf.mark", "m1");
    fake.put("/Supernote/Document/Plans/b.pdf", "%PDF-b");
    const p1 = await c.listFolderContinue(cur);
    expect(p1.hasMore).toBe(true);
    expect(p1.entries.map((e) => e.path)).toEqual(["/Supernote/Document/Plans/a.pdf.mark"]);
    const p2 = await c.listFolderContinue(p1.cursor);
    expect(p2.hasMore).toBe(false);
    expect(p2.entries.map((e) => e.path)).toEqual(["/Supernote/Document/Plans/b.pdf"]);
    const { data, entry } = await c.download("/Supernote/Document/Plans/a.pdf.mark");
    expect(new TextDecoder().decode(data)).toBe("m1");
    expect(entry?.rev).toBeTruthy();
    const all = await c.listFolder("/Supernote/Document", true);
    expect(all.entries.filter((e) => e.tag === "file").length).toBe(3);
  });

  it("maps a reset cursor to CursorReset", async () => {
    const fake = new FakeDropbox();
    fake.folder("/Supernote/Document");
    const c = client(fake);
    const cur = await c.getLatestCursor("/Supernote/Document");
    fake.resetNextContinue = true;
    await expect(c.listFolderContinue(cur)).rejects.toBeInstanceOf(CursorReset);
  });

  it("HTTP 5xx / 429 surface as DropboxError", async () => {
    const c = new DropboxClient({
      creds: CREDS,
      shadow: false,
      fetch: async (i) =>
        String(i instanceof Request ? i.url : i).endsWith("/oauth2/token")
          ? Response.json({ access_token: "t", expires_in: 100 })
          : new Response("busy", { status: 429 }),
    });
    await expect(c.getLatestCursor("/Inkloop")).rejects.toBeInstanceOf(DropboxError);
  });
});

it("Dropbox-API-Arg is ASCII-only", () => {
  const h = apiArgHeader({ path: "/Inkloop/sources/café–plan.md" });
  expect(h).toMatch(/^[\x20-\x7e]*$/);
  expect(JSON.parse(h).path).toBe("/Inkloop/sources/café–plan.md");
});

import { beforeEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.ts";
import { effectiveRoutes, effectiveSinks } from "../src/routing.ts";
import { markdownToBlocks, MAX_TEXT, richText } from "../src/sinks/notion-blocks.ts";
import type { Env } from "../src/env.ts";
import { mark } from "./support/fakes.ts";
import { fakeNotion, PARENT } from "./support/fake-notion.ts";
import { item, makeWorld, submitMd, type World } from "./support/harness.ts";

const FOLDER = "/Supernote/Document/Inkloop";

beforeEach(async () => {
  const { env } = makeWorld();
  await env.DB.prepare(`DELETE FROM kv`).run();
});

/** Submit, deliver, tick the Done box, and run everything to the end. */
async function reviewed(w: World, body: Record<string, unknown>): Promise<Record<string, any>> {
  // Each world has its own fake Dropbox; a cursor from another one would hide its changes.
  await w.env.DB.prepare(`DELETE FROM kv WHERE key LIKE '%cursor%'`).run();
  const { id, doc_id } = await submitMd(w, body);
  await w.drain();
  const title = (await item(w, id)).title as string;
  w.dbx.put(`${FOLDER}/${title} [${doc_id}].pdf.mark`, mark([1], true));
  await w.cron();
  await w.drain();
  return item(w, id);
}

// ---------------------------------------------------------------- GitHub

interface Comment {
  id: number;
  body: string;
}

function fakeGithub(w: World, opts: { comments?: Comment[]; failNext?: Response[]; loseResponse?: boolean } = {}) {
  const comments = opts.comments ?? [];
  const dispatches: unknown[] = [];
  let nextId = 1000;
  let lose = opts.loseResponse ?? false;
  w.hosts.set("api.github.com", (req, body) => {
    const fail = opts.failNext?.shift();
    if (fail) return fail;
    const url = new URL(req.url);
    let m: RegExpExecArray | null;
    if ((m = /^\/repos\/acme\/app\/issues\/7\/comments$/.exec(url.pathname)) && req.method === "GET") {
      const page = Number(url.searchParams.get("page"));
      const slice = comments.slice((page - 1) * 100, page * 100);
      const more = comments.length > page * 100;
      return Response.json(slice, { headers: more ? { link: `<https://api.github.com/x?page=${page + 1}>; rel="next"` } : {} });
    }
    if (url.pathname === "/repos/acme/app/issues/7/comments" && req.method === "POST") {
      const c = { id: nextId++, body: JSON.parse(body).body };
      comments.push(c);
      if (lose) {
        lose = false;
        return new Response("upstream timeout", { status: 502 });
      }
      return Response.json({ id: c.id, html_url: `https://github.com/acme/app/pull/7#issuecomment-${c.id}` }, { status: 201 });
    }
    if ((m = /^\/repos\/acme\/app\/issues\/comments\/(\d+)$/.exec(url.pathname)) && req.method === "PATCH") {
      const c = comments.find((x) => x.id === Number(m![1]))!;
      c.body = JSON.parse(body).body;
      return Response.json({ id: c.id, html_url: `https://github.com/acme/app/pull/7#issuecomment-${c.id}` });
    }
    if (/^\/repos\/[^/]+\/[^/]+\/dispatches$/.test(url.pathname) && req.method === "POST") {
      dispatches.push({ repo: url.pathname.split("/").slice(2, 4).join("/"), ...JSON.parse(body) });
      return new Response(null, { status: 204 });
    }
    return Response.json({ message: "Not Found" }, { status: 404 });
  });
  return { comments, dispatches };
}

const ghConfig = (extra: Record<string, unknown> = {}) => ({
  config: { sinks: { gh: { type: "github_pr_comment", allowed_repos: ["acme/*"], ...extra }, dispatch: { type: "github_dispatch", allowed_repos: ["acme/*"] } } },
  env: { GITHUB_TOKEN: "ghp_test" } as Partial<Env>,
});

describe("github_pr_comment", () => {
  it("posts one comment with a marker and signed crop links", async () => {
    const w = makeWorld(ghConfig());
    const gh = fakeGithub(w);
    const it = await reviewed(w, { reply_to: ["gh"], context: { repo: "acme/app", pr: 7 } });
    expect(it.deliveries).toEqual([{ sink: "gh", state: "sent", attempts: 1, error: null }]);
    expect(gh.comments).toHaveLength(1);
    const body = gh.comments[0]!.body;
    expect(body.startsWith(`<!-- inkloop:${it.review_id} -->`)).toBe(true);
    expect(body).toMatch(/\[crop\]\(https:\/\/hub\.test\/v1\/items\/itm_[0-9a-f]+\/files\/reviews\/rev_[0-9a-f]+\/crops\/a1\.png\?exp=\d+&sig=[\w-]+\)/);
    const exp = Number(/exp=(\d+)/.exec(body)![1]);
    expect(exp - Math.floor(w.clock.t / 1000)).toBe(7 * 24 * 3600);
    const auth = w.http.find((c) => c.method === "POST")!.headers;
    expect(auth.get("authorization")).toBe("Bearer ghp_test");
    expect(auth.get("x-github-api-version")).toBe("2022-11-28");
  });

  it("a retry after a lost response updates the comment instead of duplicating it (marker found on page 2)", async () => {
    const w = makeWorld(ghConfig({ image_links: false }));
    const gh = fakeGithub(w, { comments: Array.from({ length: 150 }, (_, i) => ({ id: i + 1, body: `chatter ${i}` })), loseResponse: true });
    const it = await reviewed(w, { reply_to: ["gh"], context: { github: { repo: "acme/app", pr: "7" } } });
    expect(it.deliveries).toEqual([{ sink: "gh", state: "sent", attempts: 2, error: null }]);
    expect(gh.comments.filter((c) => c.body.includes("inkloop:"))).toHaveLength(1);
    expect(w.http.filter((c) => c.method === "PATCH")).toHaveLength(1);
    expect(w.http.some((c) => c.url.includes("page=2"))).toBe(true);
    expect(gh.comments.at(-1)!.body).not.toContain("sig=");
  });

  it("classifies errors: missing target and 401 are permanent; rate limits honour retry-after", async () => {
    const w = makeWorld(ghConfig());
    fakeGithub(w);
    let it = await reviewed(w, { reply_to: ["gh"], context: { session: "x" } });
    expect(it.deliveries[0]).toMatchObject({ state: "failed", attempts: 1 });
    expect(it.deliveries[0].error).toContain("context.repo");

    const w2 = makeWorld(ghConfig());
    fakeGithub(w2, { failNext: [Response.json({ message: "Bad credentials" }, { status: 401 })] });
    it = await reviewed(w2, { title: "B", reply_to: ["gh"], context: { repo: "acme/app", pr: 7 } });
    expect(it.deliveries[0]).toMatchObject({ state: "failed", error: "GitHub GET /repos/acme/app/issues/7/comments answered HTTP 401: Bad credentials" });

    const w3 = makeWorld(ghConfig());
    fakeGithub(w3, {
      failNext: [Response.json({ message: "API rate limit exceeded" }, { status: 403, headers: { "x-ratelimit-remaining": "0", "retry-after": "120" } })],
    });
    it = await reviewed(w3, { title: "C", reply_to: ["gh"], context: { repo: "acme/app", pr: 7 } });
    expect(it.deliveries[0]).toMatchObject({ state: "sent", attempts: 2 });
    expect(w3.queue.retries).toEqual([{ type: "sink", attempts: 1, delaySeconds: 120 }]);

    // Without a token the sink cannot deliver at all: refused at submit time.
    const w4 = makeWorld({ config: ghConfig().config });
    const res = await w4.fetch("/v1/items", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ markdown: "# D", reply_to: ["gh"] }) });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toMatchObject({ code: "sink_unusable", message: "sink gh cannot deliver: GITHUB_TOKEN is not configured" });
  });
});

describe("github_dispatch", () => {
  it("dispatches with the item id; repo from the sink or the context; 422 is permanent", async () => {
    const w = makeWorld({
      config: {
        sinks: {
          dispatch: { type: "github_dispatch", event_type: "inkloop_done", allowed_repos: ["acme/app"] },
          fixed: { type: "github_dispatch", repo: "acme/ops", allowed_repos: ["ACME/ops"] },
        },
      },
      env: { GITHUB_TOKEN: "ghp_test" },
    });
    const gh = fakeGithub(w);
    const it = await reviewed(w, { reply_to: ["dispatch", "fixed"], context: { repo: "acme/app", pr: 7 } });
    expect(it.deliveries.map((d: any) => d.state)).toEqual(["sent", "sent"]);
    expect(gh.dispatches).toEqual(
      expect.arrayContaining([
        {
          repo: "acme/app",
          event_type: "inkloop_done",
          client_payload: { item_id: it.id, review_id: it.review_id, doc_id: it.doc_id, title: "Cache plan", status_url: `https://hub.test/v1/items/${it.id}`, context: { repo: "acme/app", pr: 7 } },
        },
        expect.objectContaining({ repo: "acme/ops", event_type: "inkloop_review" }),
      ]),
    );

    const w2 = makeWorld({ config: { sinks: { dispatch: { type: "github_dispatch", allowed_repos: ["acme/app"] } } }, env: { GITHUB_TOKEN: "ghp_test" } });
    fakeGithub(w2, { failNext: [Response.json({ message: "Validation Failed" }, { status: 422 })] });
    const it2 = await reviewed(w2, { reply_to: ["dispatch"], context: { repo: "acme/app" } });
    expect(it2.deliveries[0]).toMatchObject({ state: "failed", attempts: 1 });
  });
});

// ---------------------------------------------------------------- Dropbox folder

describe("dropbox_folder", () => {
  it("writes the review files under the outbox, overwriting on a re-run", async () => {
    const w = makeWorld();
    const it = await reviewed(w, { title: "Plan: v2?", profile: "read" });
    expect(it.deliveries).toEqual([{ sink: "dropbox_folder", state: "sent", attempts: 1, error: null }]);
    const dir = `/Inkloop/outbox/Plan v2 [${it.doc_id}]`;
    for (const f of ["review.json", "summary.md", "notes.md", "annotated.pdf"]) expect(w.dbx.file(`${dir}/${f}`), f).toBeDefined();
    expect(w.dbx.uploads().filter((u) => u.path?.startsWith(dir)).every((u) => u.mode === "overwrite")).toBe(true);

    // Re-deliver the same review: same files, no conflict.
    await w.env.DB.prepare(`UPDATE deliveries SET state = 'pending' WHERE item_id = ?1`).bind(it.id).run();
    const d = await w.env.DB.prepare(`SELECT id FROM deliveries WHERE item_id = ?1`).bind(it.id).first<{ id: string }>();
    await w.queue.send({ type: "sink", deliveryId: d!.id });
    await w.drain();
    expect((await item(w, it.id)).deliveries[0].state).toBe("sent");
  });

  it("refuses folders outside the outbox at config load", () => {
    expect(() => parseConfig(JSON.stringify({ sinks: { out: { type: "dropbox_folder", folder: "/Supernote/Document" } } }))).toThrow(/outbox/);
    expect(() => parseConfig(JSON.stringify({ sinks: { out: { type: "dropbox_folder", folder: "/Inkloop/inbox" } } }))).toThrow(/outbox/);
    expect(parseConfig(JSON.stringify({ sinks: { out: { type: "dropbox_folder", folder: "/Inkloop/outbox/reviews" } } }))).toBeTruthy();
  });
});

// ---------------------------------------------------------------- Notion

const textOf = (b: any) => (b[b.type]?.rich_text ?? []).map((r: any) => r.text.content).join("");

describe("notion", () => {
  const notionWorld = () => makeWorld({ config: { sinks: { notion: { type: "notion", parent_page_id: "01234567-89ab-cdef-0123-456789abcdef" } } }, env: { NOTION_TOKEN: "ntn_test" } });

  it("read items go to Notion by default: header, notes as blocks, the annotated PDF attached", async () => {
    const w = notionWorld();
    const notion = fakeNotion(w);
    const it = await reviewed(w, { title: "Long read", profile: "read", source_label: "example.com/essay" });
    expect(it.deliveries).toEqual([{ sink: "notion", state: "sent", attempts: 1, error: null }]);
    const [page] = [...notion.pages.values()];
    expect(page).toMatchObject({ parent: PARENT, title: "Long read", in_trash: false });
    expect(textOf(page!.children[0])).toMatch(/^example\.com\/essay · \d{4}-\d{2}-\d{2} · 1 page$/);
    expect(page!.children.map((b: any) => b.type)).toEqual(["paragraph", "divider", "paragraph", "heading_2", "quote", "paragraph", "pdf"]);
    const quote = page!.children[4].quote.rich_text;
    expect(quote.find((r: any) => r.annotations?.bold)?.text.content).toBe("marked");
    const pdf = page!.children.at(-1).pdf;
    expect(pdf).toEqual({ type: "file_upload", file_upload: { id: expect.any(String) } });
    expect(notion.uploads.get(pdf.file_upload.id)!.status).toBe("uploaded");
    const receipt = await w.env.DB.prepare(`SELECT receipt FROM deliveries WHERE item_id = ?1`).bind(it.id).first<{ receipt: string }>();
    expect(JSON.parse(receipt!.receipt)).toMatchObject({ complete: true, url: expect.stringContaining("notion.so") });
  });

  it("review items carry the agent summary", async () => {
    const w = notionWorld();
    const notion = fakeNotion(w);
    const it = await reviewed(w, { reply_to: ["notion"] });
    expect(it.deliveries[0].state).toBe("sent");
    const [page] = [...notion.pages.values()];
    expect(page!.children.some((b: any) => textOf(b) === "1 annotations.")).toBe(true);
  });

  it("a failure mid-page trashes the half page and rebuilds it once", async () => {
    const w = notionWorld();
    const notion = fakeNotion(w, { failAppendOnce: true });
    await w.env.DB.prepare(`DELETE FROM kv WHERE key LIKE '%cursor%'`).run();
    const { id, doc_id } = await submitMd(w, { profile: "read" });
    await w.drain();
    // Ink on 40 pages: notes with more than 100 blocks, so the page needs appends.
    w.dbx.put(`${FOLDER}/Cache plan [${doc_id}].pdf.mark`, mark(Array.from({ length: 40 }, (_, i) => i + 1), true));
    await w.cron();
    await w.drain();
    const it = await item(w, id);
    expect(it.deliveries).toEqual([{ sink: "notion", state: "sent", attempts: 2, error: null }]);
    const all = [...notion.pages.values()];
    expect(all.map((p) => p.in_trash)).toEqual([true, false]);
    expect(all[1]!.children.filter((b: any) => b.type === "heading_2")).toHaveLength(40);
    expect(all[1]!.children.at(-1).type).toBe("pdf");
  });

  it("without NOTION_TOKEN, read items fall back to the Dropbox folder; without Dropbox, pull only", () => {
    const cfg = parseConfig(JSON.stringify({ sinks: { notion: { type: "notion", parent_page_id: PARENT } } }));
    const dropbox = { DROPBOX_APP_KEY: "k", DROPBOX_REFRESH_TOKEN: "r" } as Env;
    const routes = (env: Partial<Env>) => effectiveRoutes(cfg, env as Env, effectiveSinks(cfg, env as Env));
    expect(routes({ ...dropbox, NOTION_TOKEN: "t" })).toEqual({ review: [], read: ["notion"] });
    expect(routes(dropbox)).toEqual({ review: [], read: ["dropbox_folder"] });
    expect(routes({})).toEqual({ review: [], read: [] });
    const explicit = parseConfig(JSON.stringify({ routes: { read: [], review: ["dropbox_folder"] } }));
    expect(effectiveRoutes(explicit, dropbox, effectiveSinks(explicit, dropbox))).toEqual({ review: ["dropbox_folder"], read: [] });
  });
});

describe("markdown to Notion blocks", () => {
  it("covers what renderNotes and renderSummary emit", () => {
    const md = [
      "# Title",
      "",
      "Highlights and notes from 1 May 2030.",
      "",
      "## Page 1",
      "",
      "> quoted \\*not italic\\* with **bold** and _caveat_",
      "",
      "1. **a1** (p1, L3): underlined, intent: comment",
      '   Marked: "foo"',
      "   Crop: a1.png",
      "",
      "- [x] done thing",
      "- [ ] open thing",
      "- [?] unclear thing",
      "- plain bullet with `code` and [a link](https://example.com/x)",
      "",
      "---",
    ].join("\n");
    const blocks = markdownToBlocks(md);
    expect(blocks.map((b) => b.type)).toEqual(["heading_1", "paragraph", "heading_2", "quote", "numbered_list_item", "to_do", "to_do", "to_do", "bulleted_list_item", "divider"]);
    expect(textOf(blocks[3])).toBe("quoted *not italic* with bold and caveat");
    expect(textOf(blocks[4])).toBe('a1 (p1, L3): underlined, intent: comment\nMarked: "foo"\nCrop: a1.png');
    expect((blocks[5] as any).to_do.checked).toBe(true);
    expect(textOf(blocks[7])).toBe("(unclear) unclear thing");
    const rt = (blocks[8] as any).bulleted_list_item.rich_text;
    expect(rt.find((r: any) => r.annotations?.code).text.content).toBe("code");
    expect(rt.find((r: any) => r.text.link).text).toEqual({ content: "a link", link: { url: "https://example.com/x" } });
  });

  it("splits long text at 2000 characters and keeps rich text arrays under 100", () => {
    expect(richText("x".repeat(4500)).map((r) => r.text.content.length)).toEqual([MAX_TEXT, MAX_TEXT, 500]);
    const many = Array.from({ length: 150 }, (_, i) => `**b${i}** `).join("");
    const blocks = markdownToBlocks(many);
    expect(blocks.length).toBe(3);
    expect(blocks.every((b) => (b as any).paragraph.rich_text.length <= 100)).toBe(true);
  });
});

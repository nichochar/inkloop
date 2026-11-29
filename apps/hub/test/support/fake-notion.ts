/** In-memory Notion API (pages, block appends, File Uploads), installed as a fake host on a World. */
import { expect } from "vitest";
import { NOTION_VERSION } from "../../src/sinks/notion.ts";
import type { World } from "./harness.ts";

export const PARENT = "0123456789abcdef0123456789abcdef";

export function fakeNotion(w: World, opts: { failAppendOnce?: boolean } = {}) {
  const pages = new Map<string, { parent: string; title: string; children: any[]; in_trash: boolean }>();
  const uploads = new Map<string, { status: string }>();
  let n = 0;
  let failAppend = opts.failAppendOnce ?? false;
  w.hosts.set("api.notion.com", (req, body) => {
    if (req.headers.get("notion-version") !== NOTION_VERSION) return Response.json({ message: "bad version" }, { status: 400 });
    if (req.headers.get("authorization") !== "Bearer ntn_test") return Response.json({ message: "unauthorized" }, { status: 401 });
    const p = new URL(req.url).pathname;
    let m: RegExpExecArray | null;
    if (p === "/v1/file_uploads" && req.method === "POST") {
      const id = `up${++n}`;
      uploads.set(id, { status: "pending" });
      expect(JSON.parse(body)).toMatchObject({ mode: "single_part", content_type: "application/pdf" });
      return Response.json({ object: "file_upload", id, status: "pending", upload_url: `https://api.notion.com/v1/file_uploads/${id}/send` });
    }
    if ((m = /^\/v1\/file_uploads\/(\w+)\/send$/.exec(p))) {
      expect(req.headers.get("content-type")).toMatch(/^multipart\/form-data; boundary=/);
      uploads.get(m[1]!)!.status = "uploaded";
      return Response.json({ id: m[1], status: "uploaded" });
    }
    if (p === "/v1/pages" && req.method === "POST") {
      const j = JSON.parse(body);
      expect(j.children.length).toBeLessThanOrEqual(100);
      const id = `page${++n}`;
      pages.set(id, { parent: j.parent.page_id, title: j.properties.title.title[0].text.content, children: j.children, in_trash: false });
      return Response.json({ object: "page", id, url: `https://www.notion.so/${id}` });
    }
    if ((m = /^\/v1\/blocks\/(\w+)\/children$/.exec(p)) && req.method === "PATCH") {
      if (failAppend) {
        failAppend = false;
        return Response.json({ message: "internal" }, { status: 500 });
      }
      const j = JSON.parse(body);
      expect(j.children.length).toBeLessThanOrEqual(100);
      pages.get(m[1]!)!.children.push(...j.children);
      return Response.json({ object: "list", results: [] });
    }
    if ((m = /^\/v1\/pages\/(\w+)$/.exec(p)) && req.method === "PATCH") {
      expect(JSON.parse(body)).toEqual({ in_trash: true });
      pages.get(m[1]!)!.in_trash = true;
      return Response.json({ id: m[1], in_trash: true });
    }
    return Response.json({ message: "not found" }, { status: 404 });
  });
  return { pages, uploads };
}


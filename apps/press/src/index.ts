import { WorkerEntrypoint } from "cloudflare:workers";
import {
  keys,
  type CropRequest,
  type InkInspection,
  type InkRegions,
  type PressService,
  type TypesetRequest,
  type TypesetResult,
} from "@inkloop/core";
import { TypstEngine, typeset } from "@inkloop/render";
import engineWasm from "@inkloop/render/engine.wasm";
import * as ink from "./ink.ts";

export interface Env {
  ARTIFACTS: R2Bucket;
}

// Compiled once per isolate by workerd; instantiated on the first typeset.
const engine = new TypstEngine(engineWasm);

const EXT = { markdown: "md", html: "html", text: "txt", pdf: "pdf" } as const;

/**
 * inkloop-press: stateless heavy lifting for the hub, over RPC. Everything
 * large moves through R2 by key; only small results cross the RPC boundary.
 */
export default class Press extends WorkerEntrypoint<Env> implements PressService {
  /**
   * Cloudflare refuses to upload a Worker with no event handler, and RPC methods
   * alone do not count. Press has no route and no workers.dev URL, so this is
   * reachable only through a service binding; it answers nothing.
   */
  override fetch(): Response {
    return new Response("inkloop-press is RPC only", { status: 404 });
  }

  async typeset(req: TypesetRequest): Promise<TypesetResult> {
    const bucket = this.env.ARTIFACTS;
    const sourceKey = keys.source(req.itemId, EXT[req.contentType]);
    const object = await bucket.get(sourceKey);
    if (!object) throw new Error(`source not found: ${sourceKey}`);
    const source = new Uint8Array(await object.arrayBuffer());

    const out = await typeset(
      engine,
      {
        docId: req.docId,
        title: req.title,
        kind: req.kind,
        profile: req.profile,
        revision: req.revision,
        date: req.date,
        ...(req.sourceLabel ? { sourceLabel: req.sourceLabel } : {}),
        contentType: req.contentType,
        source,
      },
      {
        onPage: async (page, png) => {
          await bucket.put(keys.pagePng(req.itemId, page), png, { httpMetadata: { contentType: "image/png" } });
        },
      },
    );

    await bucket.put(keys.pdf(req.itemId), out.pdf, { httpMetadata: { contentType: "application/pdf" } });
    // The layout map goes last: once it exists, everything it describes does too.
    await bucket.put(keys.layout(req.itemId), JSON.stringify(out.layout), {
      httpMetadata: { contentType: "application/json" },
    });
    await this.#deletePagesAfter(req.itemId, out.layout.pages);

    return {
      pages: out.layout.pages,
      pdfBytes: out.pdf.length,
      warnings: out.warnings,
      ...(out.sourceTitle ? { sourceTitle: out.sourceTitle } : {}),
    };
  }

  inspectInk(req: { itemId: string; markSha256: string }): Promise<InkInspection> {
    return ink.inspectInk(this.env.ARTIFACTS, req);
  }

  analyzeInk(req: { itemId: string; reviewId: string; markSha256: string }): Promise<InkRegions> {
    return ink.analyzeInk(this.env.ARTIFACTS, req);
  }

  crop(req: { itemId: string; reviewId: string; markSha256: string; crops: CropRequest[] }): Promise<{ written: string[] }> {
    return ink.crop(this.env.ARTIFACTS, req);
  }

  /** A re-typeset with fewer pages must not leave stale page images behind. */
  async #deletePagesAfter(itemId: string, pages: number): Promise<void> {
    const prefix = keys.pagePng(itemId, 1).replace(/p001\.png$/, "");
    const stale: string[] = [];
    let cursor: string | undefined;
    do {
      const list = await this.env.ARTIFACTS.list({ prefix, ...(cursor ? { cursor } : {}) });
      for (const o of list.objects) {
        const n = Number(/p(\d+)\.png$/.exec(o.key)?.[1]);
        if (n > pages) stale.push(o.key);
      }
      cursor = list.truncated ? list.cursor : undefined;
    } while (cursor);
    if (stale.length) await this.env.ARTIFACTS.delete(stale);
  }
}

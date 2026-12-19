import { env, exports } from "cloudflare:workers";
import { keys, LayoutMap, MAX_HTML_BYTES, PRESS_REJECT_PREFIX, type PressService, type TypesetRequest } from "@inkloop/core";
import { beforeEach, describe, expect, it } from "vitest";

interface TestEnv {
  ARTIFACTS: R2Bucket;
  PLAN_MD: ArrayBuffer;
  QUESTIONNAIRE_MD: ArrayBuffer;
  ARTICLE_HTML: ArrayBuffer;
  SAMPLE_PDF: ArrayBuffer;
}

const E = env as unknown as TestEnv;
// The default export through its own service binding: a real RPC round trip.
const press = (exports as unknown as { default: PressService }).default;

const ext = { markdown: "md", html: "html", text: "txt", pdf: "pdf" } as const;

function request(itemId: string, contentType: TypesetRequest["contentType"], title = ""): TypesetRequest {
  return { itemId, docId: "ae0a8a", title, kind: "plan", profile: "review", revision: 1, contentType, date: "2026-11-29" };
}

async function store(itemId: string, contentType: TypesetRequest["contentType"], body: ArrayBuffer | string) {
  await E.ARTIFACTS.put(keys.source(itemId, ext[contentType]), body);
}

/** The error an RPC call rejects with. RPC promises must be consumed with `then` or they report as unhandled. */
function failure(call: Promise<unknown>): Promise<Error> {
  return call.then(
    () => {
      throw new Error("expected the call to fail");
    },
    (e: Error) => e,
  );
}

async function listKeys(prefix: string): Promise<string[]> {
  return (await E.ARTIFACTS.list({ prefix })).objects.map((o) => o.key).sort();
}

describe("press.typeset over RPC, in workerd, against local R2", () => {
  beforeEach(async () => {
    const all = await E.ARTIFACTS.list();
    if (all.objects.length) await E.ARTIFACTS.delete(all.objects.map((o) => o.key));
  });

  it("typesets markdown into doc.pdf, page PNGs and layout.json", async () => {
    await store("it1", "markdown", E.PLAN_MD);
    const result = await press.typeset(request("it1", "markdown", "Debounce and idempotency for the .mark watcher"));
    expect(result).toMatchObject({ pages: 3, warnings: [] });

    expect(await listKeys("items/it1/")).toEqual([
      "items/it1/doc.pdf",
      "items/it1/layout.json",
      "items/it1/pages/p001.png",
      "items/it1/pages/p002.png",
      "items/it1/pages/p003.png",
      "items/it1/source.md",
    ]);
    const pdf = await E.ARTIFACTS.get(keys.pdf("it1"));
    expect(pdf!.size).toBe(result.pdfBytes);
    expect(pdf!.httpMetadata?.contentType).toBe("application/pdf");
    const png = new Uint8Array(await (await E.ARTIFACTS.get(keys.pagePng("it1", 1)))!.arrayBuffer());
    expect([...png.subarray(1, 4)]).toEqual([0x50, 0x4e, 0x47]);
    // IHDR: 1920 x 2560, 8-bit grayscale.
    const ihdr = new DataView(png.buffer, 16, 10);
    expect([ihdr.getUint32(0), ihdr.getUint32(4), png[24], png[25]]).toEqual([1920, 2560, 8, 0]);
    const layout = LayoutMap.parse(await (await E.ARTIFACTS.get(keys.layout("it1")))!.json());
    expect(layout.pages).toBe(3);
    expect(layout.fields.filter((f) => f.kind === "checkbox")).toHaveLength(7);
  });

  it("ships vector diagrams and keeps an explainer section together in the worker", async () => {
    const source = "Filler.\n\n".repeat(18) +
      "## Delivery\n\nFollow item 42.\n\n~~~diagram flow\nClient -> Hub: send\nHub -> Tablet: PDF\n~~~\n\nNotice the last hop.\n\nWhat failed?\n\n~~~answer\n~~~";
    await store("lesson", "markdown", source);
    const result = await press.typeset({ ...request("lesson", "markdown"), kind: "explainer" });
    expect(result).toMatchObject({ pages: 2, warnings: [] });
    const layout = LayoutMap.parse(await (await E.ARTIFACTS.get(keys.layout("lesson")))!.json());
    const step = layout.blocks.filter((b) => b.text !== "Filler.");
    expect(step.map((b) => b.page)).toEqual([2, 2, 2, 2, 2, 2]);
    expect(step[2]).toMatchObject({ type: "diagram", src: { start_line: 41, end_line: 44 } });
    expect(layout.fields.find((f) => f.kind === "answer")).toMatchObject({ page: 2, rect_pt: { h: 156 } });
  });

  it("typesets HTML and returns the title it found", async () => {
    await store("it2", "html", E.ARTICLE_HTML);
    const result = await press.typeset(request("it2", "html"));
    expect(result.sourceTitle).toBe("The quiet case for paper");
    expect(result.warnings).toEqual(["remote images are not fetched; printed their alt text instead"]);
  });

  it("accepts a 4.5 MB fetched page and rejects one over the HTML limit", async () => {
    const article = `<article><h1>The real story</h1>${"<p>Reading on paper is slower, and that is the point.</p>".repeat(60)}</article>`;
    const scripts = `<script>${"window.track && track({event: 'view', id: 12345});\n".repeat(80_000)}</script>`;
    const page = `<html><head><title>The real story | News</title>${scripts}</head><body>${article}</body></html>`;
    expect(page.length).toBeGreaterThan(4_000_000);
    await store("big", "html", page);
    const result = await press.typeset(request("big", "html"));
    expect(result.sourceTitle).toBe("The real story");
    expect(result.pages).toBeGreaterThanOrEqual(1);

    await store("huge", "html", " ".repeat(MAX_HTML_BYTES + 1));
    expect((await failure(press.typeset(request("huge", "html")))).message).toMatch(new RegExp(`^${PRESS_REJECT_PREFIX}source is`));
  });

  it("places PDF pages", async () => {
    await store("it3", "pdf", E.SAMPLE_PDF);
    const result = await press.typeset(request("it3", "pdf", "Sample"));
    expect(result.pages).toBe(3);
    const layout = LayoutMap.parse(await (await E.ARTIFACTS.get(keys.layout("it3")))!.json());
    expect(layout.blocks.map((b) => b.type)).toEqual(["page", "page", "page"]);
  });

  it("rejects a broken PDF with the reject prefix and writes nothing", async () => {
    await store("it4", "pdf", "%PDF-1.4 not really");
    expect((await failure(press.typeset(request("it4", "pdf", "x")))).message).toMatch(new RegExp(`^${PRESS_REJECT_PREFIX}`));
    expect(await listKeys("items/it4/")).toEqual(["items/it4/source.pdf"]);
  });

  it("fails plainly (retryable) when the source is missing", async () => {
    expect((await failure(press.typeset(request("missing", "markdown")))).message).toBe("source not found: items/missing/source.md");
  });

  it("is idempotent and removes page images a shorter revision no longer has", async () => {
    await store("it5", "markdown", E.PLAN_MD);
    await press.typeset(request("it5", "markdown"));
    const first = await (await E.ARTIFACTS.get(keys.layout("it5")))!.text();
    await press.typeset(request("it5", "markdown"));
    expect(await (await E.ARTIFACTS.get(keys.layout("it5")))!.text()).toBe(first);

    await store("it5", "markdown", "# Short now\n\nOne page.\n");
    const result = await press.typeset(request("it5", "markdown"));
    expect(result.pages).toBe(1);
    expect((await listKeys("items/it5/pages/")).length).toBe(1);
  });

  it("typesets a 5-page markdown document well under 5 s", async () => {
    const plan = new TextDecoder().decode(E.PLAN_MD);
    const questionnaire = new TextDecoder().decode(E.QUESTIONNAIRE_MD);
    await store("it6", "markdown", `${plan}\n\n${questionnaire.replace(/^# /m, "## ")}\n\n${plan.replace(/^# /m, "## ")}`);
    // Warm: the engine instance already exists from earlier tests in this isolate.
    const started = Date.now();
    const result = await press.typeset(request("it6", "markdown"));
    const ms = Date.now() - started;
    expect(result.pages).toBeGreaterThanOrEqual(5);
    expect(ms).toBeLessThan(5000);
    console.log(`${result.pages}-page markdown in workerd: ${ms} ms`);
  });
});

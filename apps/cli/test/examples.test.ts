import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

/** The GitHub workflows and the skill live outside this package but are checked here, since they cannot run locally. */
const root = new URL("../../../", import.meta.url);
const load = async (path: string) => readFile(new URL(path, root), "utf8");

interface Step {
  name?: string;
  uses?: string;
  run?: string;
  with?: Record<string, string>;
  env?: Record<string, string>;
}
interface Workflow {
  on: Record<string, { types?: string[] }>;
  jobs: Record<string, { if?: string; permissions: Record<string, string>; steps: Step[] }>;
}

async function workflow(name: string): Promise<Workflow> {
  const doc = parse(await load(`examples/github/${name}`), { strict: true, uniqueKeys: true }) as Workflow;
  expect(Object.keys(doc.jobs)).toHaveLength(1);
  return doc;
}

/** Event fields a PR author or a dispatch sender controls must never be pasted into shell text. */
function expectNoInjection(wf: Workflow) {
  for (const job of Object.values(wf.jobs)) {
    for (const step of job.steps) {
      expect(step.run ?? "").not.toMatch(/\$\{\{[^}]*(github\.event|steps\.)[^}]*\}\}/);
    }
  }
}

describe("examples/github", () => {
  it("explain-pr.yml: PR opened/ready, skips drafts and forks, sends with curl", async () => {
    const wf = await workflow("explain-pr.yml");
    expect(wf.on.pull_request!.types).toEqual(["opened", "ready_for_review"]);
    const job = wf.jobs.explain!;
    expect(job.if).toContain("!github.event.pull_request.draft");
    expect(job.if).toContain("head.repo.full_name == github.repository");
    expect(job.permissions).toEqual({ contents: "read", "pull-requests": "write", "id-token": "write" });
    const uses = job.steps.map((s) => s.uses).filter(Boolean);
    expect(uses).toEqual(["actions/checkout@v4", "anthropics/claude-code-action@v1"]);
    const claude = job.steps.find((s) => s.uses?.startsWith("anthropics/"))!;
    expect(Object.keys(claude.with!).sort()).toEqual(["anthropic_api_key", "claude_args", "claude_code_oauth_token", "github_token", "prompt"]);
    expect(claude.with!.prompt).toContain("```answer");
    expect(claude.with!.prompt).not.toContain("pull_request.title");
    const send = job.steps.find((s) => s.name === "Send to inkloop")!;
    expect(send.run).toContain("/v1/items");
    expect(send.run).toContain("Idempotency-Key");
    expect(send.run).toContain('kind: "explainer"');
    expect(send.run).toContain('thread_key: "\\($repo)#\\($pr)"');
    expect(send.env!.INKLOOP_TOKEN).toBe("${{ secrets.INKLOOP_TOKEN }}");
    expectNoInjection(wf);
  });

  it("apply-review.yml: repository_dispatch inkloop_review, validates the payload first", async () => {
    const wf = await workflow("apply-review.yml");
    expect(wf.on.repository_dispatch!.types).toEqual(["inkloop_review"]);
    const job = wf.jobs.apply!;
    expect(job.permissions.contents).toBe("write");
    expect(job.steps[0]!.run).toContain("^itm_[A-Za-z0-9]+$");
    expect(job.steps.some((s) => s.uses === "anthropics/claude-code-action@v1")).toBe(true);
    expectNoInjection(wf);
  });
});

describe("skill/inkloop/SKILL.md", () => {
  it("has Agent Skills frontmatter", async () => {
    const text = await load("skill/inkloop/SKILL.md");
    const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
    expect(m).not.toBeNull();
    const fm = parse(m![1]!) as { name: string; description: string };
    expect(fm.name).toBe("inkloop");
    expect(fm.description.length).toBeGreaterThan(50);
    expect(fm.description.length).toBeLessThanOrEqual(1024);
    expect(Object.keys(fm as object).every((k) => ["name", "description", "license", "compatibility", "metadata", "allowed-tools"].includes(k))).toBe(true);
  });
});

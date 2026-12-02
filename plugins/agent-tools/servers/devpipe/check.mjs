import { z } from "zod";
import { arg, defineTool, within } from "../../lib/tool.mjs";
import { devpipeHome, devpipeTools, inside, todoArtifacts, todoId } from "../../lib/devpipe.mjs";

export const meta = {
  why: "Lets a session hold its QA checklist, handoff page or onboarding file to devpipe's own checks before it answers, without a shell.",
  layer: "check",
  takes: ["check-devpipe-work"],
};

export default defineTool({
  name: "Devpipe_Check",
  description:
    "Check a piece of your work the way devpipe will, and fix what it reports before you answer. " +
    "walk: a QA checklist's schema, acceptance coverage and staging fixtures (checks: the checks.json path, in your working directory or the todo's folder; todo: its brief's todo). " +
    "handoff: a QA handoff page's shape (slug: its docs/handoff/<slug> folder). " +
    "onboarding: an onboarding.yaml's fields (file: its path; rework: true for a rework's file).",
  input: {
    kind: z.enum(["walk", "handoff", "onboarding"]).describe("what to check"),
    todo: todoId("the todo the work belongs to, e.g. SR-1234; walk reads its brief, and its folder holds files you may check").optional(),
    checks: arg("walk: the checks.json path, in your working directory or the todo's folder").optional(),
    slug: arg("handoff: the page's folder name under docs/handoff").optional(),
    file: arg("onboarding: the onboarding.yaml path, in your working directory or the todo's folder").optional(),
    rework: z.boolean().optional().describe("onboarding: check it as a rework's file"),
  },
  meta,
  readOnly: true,
  async command({ kind, todo, checks, slug, file, rework }, ctx) {
    const node = (script, args) => ({ program: "node", args: [script, ...args], timeoutMs: 5 * 60 * 1000 });
    if (kind === "walk") {
      if (!checks) throw new Error("walk needs checks, the checks.json path");
      const art = todo ? await todoArtifacts(ctx, todo) : undefined;
      inside([ctx.cwd, ...(art ? [art] : [])], checks, ctx.cwd);
      return node(`${devpipeTools(ctx.env)}/walk.mjs`, [`--validate=${checks}`, ...(art ? [`--art=${art}`] : [])]);
    }
    if (kind === "handoff") {
      if (!slug) throw new Error("handoff needs slug, the page's folder under docs/handoff");
      within(ctx.cwd, `docs/handoff/${slug}`);
      return node(`${devpipeHome(ctx.env)}/handoff/scripts/handoff-shape.mjs`, [slug, "--check"]);
    }
    if (!file) throw new Error("onboarding needs file, the onboarding.yaml path");
    const roots = [ctx.cwd, ...(todo ? [await todoArtifacts(ctx, todo)] : [])];
    return node(`${devpipeTools(ctx.env)}/onboarding.mjs`, ["check", inside(roots, file, ctx.cwd), ...(rework ? ["--rework"] : [])]);
  },
});

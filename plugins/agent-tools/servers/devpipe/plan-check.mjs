import { z } from "zod";
import { defineTool } from "../../lib/tool.mjs";
import { mainCheckout } from "../../lib/checkout.mjs";
import { devpipeTools, todoId } from "../../lib/devpipe.mjs";
import { commandReport } from "../../lib/shape.mjs";

export const meta = {
  why: "Lets a Design planner hold its draft plan to the plan check the stage runs on its answer, without a shell or the gate's machinery.",
  layer: "check",
  takes: ["check-devpipe-plan"],
};

const PHASE = z
  .object({
    title: z.string(),
    tasks: z.array(z.string()),
    files: z.array(z.string()).describe("every repo path the phase adds, changes or deletes"),
    pins: z.array(z.string()).optional().describe("test files the phase keeps passing on the base"),
  })
  .passthrough();

/** The check's JSON line as one line per failure, which the stage's own run of the check finds the same. */
function failuresReport(result) {
  let verdict;
  try {
    verdict = JSON.parse(result.stdout.trim().split("\n").pop());
  } catch {
    return commandReport("Devpipe_PlanCheck", result);
  }
  if (!Array.isArray(verdict.failures)) return { status: `Devpipe_PlanCheck: failed: ${verdict.error ?? result.stdout.trim()}`, isError: true };
  const notes = verdict.unread ? [verdict.unread] : [];
  if (!verdict.failures.length) return { status: "Devpipe_PlanCheck: the plan passes", lines: notes, isError: false };
  return {
    status: `Devpipe_PlanCheck: ${verdict.failures.length} failure(s); fix each in the plan`,
    failures: verdict.failures.map((f) => `${f.id}: ${f.text}`),
    lines: notes,
    isError: false,
  };
}

export default defineTool({
  name: "Devpipe_PlanCheck",
  description:
    "Run devpipe's plan check on your draft Design plan: open PRs that change the same files, spec owners the build gate needs updated in the same phase, pins the red-green gate refuses, and phase size caps. " +
    "Returns each failure as its id and what to change. plan: the plan as you will return it, its phases with their files and pins.",
  input: {
    todo: todoId("the todo you are planning, e.g. SR-1234"),
    plan: z
      .object({ phases: z.array(PHASE).min(1), laterStages: z.array(z.string()).optional() })
      .passthrough()
      .describe("the plan as you will return it"),
  },
  meta,
  readOnly: true,
  cap: { maxLines: 400, maxBytes: 40_000 },
  async command({ todo, plan }, ctx) {
    const root = await mainCheckout(ctx);
    return { program: "node", args: [`${devpipeTools(ctx.env)}/plan-check.mjs`, "check", todo, "--root", root], stdin: JSON.stringify(plan), timeoutMs: 5 * 60 * 1000 };
  },
  shape: failuresReport,
});

import { defineTool } from "../../lib/tool.mjs";
import { verdictReport } from "../../lib/shape.mjs";

export const meta = {
  why: "Shows an agent each of the repo's groundwork rules beside the enforcer that checks it, so it can find an existing rule before writing one.",
  layer: "check",
  takes: ["run-plugin-script", "list-rules"],
};

export default defineTool({
  name: "Groundwork_RulesList",
  description: "List the repo's groundwork rules by category: each rule's id, why it exists, its layer and kind, what enforces it, the fix, and whether it has a baseline.",
  input: {},
  meta,
  readOnly: true,
  cap: { maxLines: 800, maxBytes: 80_000 },
  command(_input, ctx) {
    return { program: "node", args: [`${ctx.pluginDir("groundwork")}/bin/groundwork.mjs`, "rules", "list", "--json"], cwd: ctx.cwd, timeoutMs: 60 * 1000 };
  },
  shape(result) {
    return verdictReport("Groundwork_RulesList", result, ({ categories = [] }) => {
      const count = categories.reduce((n, c) => n + (c.rules ?? []).length, 0);
      return {
        status: `${count} rule${count === 1 ? "" : "s"} in ${categories.length} categor${categories.length === 1 ? "y" : "ies"}`,
        lines: categories.flatMap((c) => [
          `## ${c.category}`,
          ...(c.rules ?? []).flatMap((r) => [
            `${r.id}  [${r.layer}, ${r.kind}, enforced by ${r.enforcer}${r.baselined ? ", baselined" : ""}]`,
            `  why: ${r.why}`,
            `  fix: ${r.fix}`,
          ]),
          "",
        ]),
      };
    });
  },
});

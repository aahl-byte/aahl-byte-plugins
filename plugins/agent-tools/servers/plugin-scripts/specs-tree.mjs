import { z } from "zod";
import { defineTool } from "../../lib/tool.mjs";

export const meta = {
  why: "Prints the specs/ parent-child tree that the manage-specs skill audits, with the project's own spec-tree command when it has one.",
  layer: "type",
  takes: ["run-plugin-script"],
};

export default defineTool({
  name: "Specs_Tree",
  description: "Print the project's spec tree (each spec's parent and children from its frontmatter); json: the frontmatter as JSON.",
  input: { json: z.boolean().optional() },
  meta,
  readOnly: true,
  command({ json }, ctx) {
    const own = ctx.config.specs;
    if (own) return { program: own[0], args: [...own.slice(1), ...(json ? ["--json"] : [])] };
    return { program: "python3", args: [`${ctx.pluginDir("spec-management")}/scripts/spec-tree.py`, ...(json ? ["--json"] : [])] };
  },
});

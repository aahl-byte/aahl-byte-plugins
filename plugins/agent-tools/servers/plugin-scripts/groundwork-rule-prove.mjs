import { arg, defineTool } from "../../lib/tool.mjs";
import { verdictReport } from "../../lib/shape.mjs";

export const meta = {
  why: "Lets a builder prove a new groundwork rule against the real violation it came from, and see which side was wrong when it isn't proven.",
  layer: "check",
  takes: ["run-plugin-script", "prove-rule"],
};

const sample = (s) => JSON.stringify(s.sample);

export default defineTool({
  name: "Groundwork_RuleProve",
  description:
    "Run one groundwork rule against its fixtures. Proven when every violation in fails is caught and every sample in passes gets through; " +
    "otherwise lists each sample on the wrong side.",
  input: {
    id: arg("the rule id"),
  },
  meta,
  readOnly: true,
  cap: { maxLines: 400, maxBytes: 40_000 },
  command({ id }, ctx) {
    return { program: "node", args: [`${ctx.pluginDir("groundwork")}/bin/groundwork.mjs`, "rules", "prove", id, "--json"], cwd: ctx.cwd, timeoutMs: 5 * 60 * 1000 };
  },
  shape(result, { id }) {
    return verdictReport("Groundwork_RuleProve", result, ({ rule = id, ok, fails = [], passes = [] }) => ({
      status: ok ? `${rule}: proven` : `${rule}: not proven`,
      failures: [
        ...fails.filter((f) => f.result !== "failed").map((f) => `a violation got through: ${sample(f)}`),
        ...passes.filter((p) => p.result !== "passed").map((p) => `sanctioned code was refused: ${sample(p)}${p.message ? `\n  ${p.message}` : ""}`),
      ],
      lines: [
        ...fails.map((f) => `fails  ${f.result}  ${sample(f)}${f.message ? `  (${f.message})` : ""}`),
        ...passes.map((p) => `passes ${p.result}  ${sample(p)}${p.message ? `  (${p.message})` : ""}`),
      ],
    }));
  },
});

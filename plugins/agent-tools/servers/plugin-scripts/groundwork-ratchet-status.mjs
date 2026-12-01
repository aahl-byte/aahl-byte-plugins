import { defineTool } from "../../lib/tool.mjs";
import { verdictReport } from "../../lib/shape.mjs";

export const meta = {
  why: "Shows an agent violation counts against the groundwork ratchet's baseline, and where any new ones are, without letting it change the baseline.",
  layer: "check",
  takes: ["run-plugin-script", "read-ratchet"],
};

export default defineTool({
  name: "Groundwork_RatchetStatus",
  description: "Current violation counts by rule against the ratchet's baseline, with each fingerprint over its baseline and the file:line where it was seen.",
  input: {},
  meta,
  readOnly: true,
  cap: { maxLines: 600, maxBytes: 60_000 },
  command(_input, ctx) {
    return { program: "node", args: [`${ctx.pluginDir("groundwork")}/bin/groundwork.mjs`, "ratchet", "--json"], cwd: ctx.cwd, timeoutMs: 5 * 60 * 1000 };
  },
  shape(result) {
    return verdictReport("Groundwork_RatchetStatus", result, ({ ok, rules = [] }) => {
      const over = rules.filter((r) => (r.over ?? []).length);
      return {
        status: ok ? "ratchet: every rule at or under its baseline" : `ratchet: ${over.length} rule${over.length === 1 ? "" : "s"} over baseline`,
        failures: over.flatMap((r) =>
          r.over.map((f) => `${r.rule} ${f.fingerprint}: ${f.count} against a baseline of ${f.baseline}, seen at ${(f.seen ?? []).join(", ")}`)
        ),
        lines: rules.map((r) => `${r.rule} (${r.category}): ${r.current} of baseline ${r.baseline}`),
      };
    });
  },
});

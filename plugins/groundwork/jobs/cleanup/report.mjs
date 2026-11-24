// Reports what got past the doors at the cleanup base.
import fs from "node:fs";
import path from "node:path";
import { job } from "../../lib/harness.mjs";
import { MINUTE, PLUGIN, tail } from "../../lib/rh.mjs";

export const meta = {
  id: "cleanup.report",
  why: "Lists every leak the doors let through, as items a triage can judge one by one.",
  needs: ["checkout"],
  gives: "report",
  effects: ["runs:lib/cleanup/report.mjs", "writes:<round>/report.md"],
};

const SCRIPT = path.join(PLUGIN, "lib", "cleanup", "report.mjs");

export default job({
  ...meta,
  async run({ io, rec }, { checkout }) {
    const r = await io.run(process.execPath, [SCRIPT, "--repo", checkout, "--out", rec.dir], { cwd: checkout, timeoutMs: 15 * MINUTE });
    if (r.exit !== 0) throw new Error(`report failed: ${tail(r.stderr || r.stdout, 10)}`);
    return JSON.parse(fs.readFileSync(rec.file("report.json"), "utf8"));
  },
});

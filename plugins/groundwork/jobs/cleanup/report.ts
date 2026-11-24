// Reports what got past the doors at the cleanup base.
import fs from "node:fs";
import path from "node:path";
import { MINUTE, PLUGIN, tail } from "../../lib/rh.ts";
import type { JobMeta, Rh } from "../../lib/types.ts";
import type { Report } from "../../lib/cleanup/types.ts";

export const meta = {
  id: "cleanup.report",
  why: "Lists every leak the doors let through, as items a triage can judge one by one.",
  effects: ["runs:lib/cleanup/report.mjs", "writes:<round>/report.md"],
} satisfies JobMeta;

const SCRIPT = path.join(PLUGIN, "lib", "cleanup", "report.mjs");

/** Runs the report script on the checkout into the round folder and returns the parsed report. */
export async function makeReport(rh: Pick<Rh, "io" | "rec">, { checkout }: { checkout: string }): Promise<Report> {
  const r = await rh.io.run(process.execPath, [SCRIPT, "--repo", checkout, "--out", rh.rec.dir], { cwd: checkout, timeoutMs: 15 * MINUTE });
  if (r.exit !== 0) throw new Error(`report failed: ${tail(r.stderr || r.stdout, 10)}`);
  return JSON.parse(fs.readFileSync(rh.rec.file("report.json"), "utf8")) as Report;
}

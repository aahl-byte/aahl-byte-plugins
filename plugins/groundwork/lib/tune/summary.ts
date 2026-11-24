// A tune round's summary.md: the classes, the questions for a person and each class's outcome.
import { MINUTE } from "../rh.ts";
import type { Rh } from "../types.ts";
import type { Classes, Observation, TuneLine } from "./types.ts";

export function tuneSummary(values: Record<string, unknown>, { round, base, cfg }: Rh): string {
  const { pending = [], classes, outcomes = [] } = values as { pending?: Observation[]; classes?: Classes; outcomes?: TuneLine[] };
  const out = [`# Tune ${round}`, "", `Base ${base}. ${pending.length} observations pending; a class needs ${cfg.observe?.repeatsBeforeConvert ?? 2}.`, ""];
  if (classes) {
    out.push("## Classes", "", "| class | fix | misses | plan |", "|---|---|---|---|");
    for (const c of classes.classes) out.push(`| \`${c.id}\` | ${c.fix.kind} | ${c.observations.length} | ${c.fix.plan} |`);
    out.push("");
    if (classes.skipped?.length) out.push("## Skipped", "", ...classes.skipped.map((s) => `- \`${s.key}\`: ${s.why}`), "");
    if (classes.questions?.length) out.push("## Questions for a person", "", ...classes.questions.map((q) => `- \`${q.class ?? "round"}\`: ${q.question}`), "");
  }
  if (outcomes.length) {
    out.push("## Outcomes", "", "| class | outcome | prove | gate | PR | build $ | minutes |", "|---|---|---|---|---|---|---|");
    for (const o of outcomes) {
      const mark = (x?: { pass: boolean }) => (x ? (x.pass ? "pass" : "fail") : "-");
      const s = o.build?.session;
      out.push(`| \`${o.class}\` | ${o.outcome} | ${mark(o.prove)} | ${mark(o.gate)} | ${o.pr ?? "-"} | ${s?.costUsd?.toFixed(2) ?? "-"} | ${((s?.durationMs ?? 0) / MINUTE).toFixed(1)} |`);
    }
    out.push("");
  }
  return out.join("\n");
}

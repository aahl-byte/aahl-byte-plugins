// A tune round's summary.md: the classes, the questions for a person and each class's outcome.
import { MINUTE } from "../rh.ts";
import type { Rh } from "../types.ts";
import type { TuneCache } from "./types.ts";

export function tuneSummary({ round, base }: Pick<Rh, "round" | "base">, { pending = [], classes, items }: TuneCache, repeats: number): string {
  const outcomes = Object.values(items);
  const out = [`# Tune ${round}`, "", `Base ${base}. ${pending.length} observations pending; a class needs ${repeats}.`, ""];
  if (classes) {
    out.push("## Classes", "", "| class | fix | misses | plan |", "|---|---|---|---|");
    for (const c of classes.classes) out.push(`| \`${c.id}\` | ${c.fix.kind} | ${c.observations.length} | ${c.fix.plan} |`);
    out.push("");
    if (classes.skipped?.length) out.push("## Skipped", "", ...classes.skipped.map((s) => `- \`${s.key}\`: ${s.why}`), "");
    if (classes.questions?.length) out.push("## Questions for a person", "", ...classes.questions.map((q) => `- \`${q.class ?? "round"}\`: ${q.question}`), "");
  }
  if (outcomes.length) {
    out.push("## Outcomes", "", "| class | outcome | prove | gate | PR | review | build $ | minutes |", "|---|---|---|---|---|---|---|---|");
    for (const o of outcomes) {
      const mark = (x?: { pass: boolean }) => (x ? (x.pass ? "pass" : "fail") : "-");
      const s = o.build?.session;
      const reviews = o.reviews?.map((r) => r.verdict).join(", ") || "-";
      out.push(`| \`${o.class}\` | ${o.outcome} | ${mark(o.prove)} | ${mark(o.gate)} | ${o.pr ?? "-"} | ${reviews} | ${s?.costUsd?.toFixed(2) ?? "-"} | ${((s?.durationMs ?? 0) / MINUTE).toFixed(1)} |`);
    }
    out.push("");
  }
  return out.join("\n");
}

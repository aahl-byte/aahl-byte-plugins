// A fleet round's summary.md: the projects read, the classes with their owners, and where each went.
import type { Rh } from "../types.ts";
import type { FleetCache } from "./types.ts";

export function fleetSummary({ round, base }: Pick<Rh, "round" | "base">, { projects = [], pending = [], classes, items }: FleetCache, repeats: number): string {
  const out = [`# Fleet ${round}`, "", `Projects: ${projects.map((p) => p.key).join(", ") || "none"}. ${pending.length} observations pending; a class needs ${repeats}. Pipeline base ${base}.`, ""];
  if (classes) {
    out.push("## Classes", "", "| class | owner | site | projects | fix | misses | outcome | PR or todo |", "|---|---|---|---|---|---|---|---|");
    for (const c of classes.classes) {
      const line = items[c.id];
      const projectsOf = [...new Set(c.observations.map((k) => k.split(":")[0]))].join(", ");
      out.push(`| \`${c.id}\` | ${c.owner} | ${c.site ? `\`${c.site}\`` : "-"} | ${projectsOf} | ${c.fix.kind} | ${c.observations.length} | ${line?.outcome ?? "-"} | ${line?.pr ?? line?.todo ?? "-"} |`);
    }
    out.push("");
    if (classes.skipped?.length) out.push("## Skipped", "", ...classes.skipped.map((s) => `- \`${s.key}\`: ${s.why}`), "");
    if (classes.questions?.length) out.push("## Questions for a person", "", ...classes.questions.map((q) => `- \`${q.class ?? "round"}\`: ${q.question}`), "");
  }
  return out.join("\n");
}

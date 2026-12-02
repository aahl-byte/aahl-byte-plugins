// Files a groundwork or agent-tools class as a todo in groundwork's own repo, for its maintainer's loop.
import { MINUTE, must } from "../../lib/rh.ts";
import type { JobMeta, Rh } from "../../lib/types.ts";
import type { Observation } from "../../lib/tune/types.ts";
import type { FleetClass } from "../../lib/fleet/types.ts";

export const meta = {
  id: "fleet.file-todo",
  why: "Hands a class groundwork or agent-tools owns to the loop that maintains them, with every miss it came from.",
  effects: ["runs:todo add in <groundwork repo>"],
} satisfies JobMeta;

/** The todo's request: the class, its fix and each miss with its project and origin. */
export function todoRequest(cls: FleetClass, pending: Observation[]): string {
  const byKey = new Map(pending.map((o) => [o.key, o]));
  return [
    `**${cls.summary}**`,
    "",
    `- site: \`${cls.site}\``,
    `- fix: ${cls.fix.kind}: ${cls.fix.plan}`,
    `- why this kind: ${cls.fix.why}`,
    "",
    "Misses:",
    "",
    ...cls.observations.map((k) => {
      const o = byKey.get(k);
      return `- \`${k}\`: ${o?.what ?? "(not in this round)"}${o?.fix ? ` (fixed by: ${o.fix})` : ""}`;
    }),
  ].join("\n");
}

/** Files the class with `todo add` in the repo; returns todo's reply, which names the new item. Throws when todo refuses. */
export async function fileTodo(rh: Pick<Rh, "io">, { repo, cls, pending }: { repo: string; cls: FleetClass; pending: Observation[] }): Promise<string> {
  const title = `Fleet: ${cls.summary}`.slice(0, 120);
  const r = await must(rh.io, "todo", ["add", title, "--request", todoRequest(cls, pending), "--type", "suggestion", "--section", "fleet"], { cwd: repo, timeoutMs: MINUTE });
  return r.stdout.trim().split("\n")[0];
}

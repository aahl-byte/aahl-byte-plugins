// Cleans one real item in its own worktree.
import path from "node:path";
import { hasChanges } from "../../lib/rh.ts";
import type { Changed, JobMeta, Rh } from "../../lib/types.ts";
import type { CleanAnswer, PlanEntry } from "../../lib/cleanup/types.ts";

export const meta = {
  id: "cleanup.clean",
  why: "Fixes one leak in a fresh no-shell session, so no item inherits another's context.",
  effects: ["writes:<worktree>", "writes:<worktree>/doors/flags.json", "runs:role tools in <worktree>"],
  brief: "cleanup-clean",
  session: { role: "cleanup", model: "opus", effort: "high", timeoutMin: 120 },
} satisfies JobMeta;

export const CLEANER_SCHEMA = {
  type: "object",
  properties: {
    outcome: { type: "string", enum: ["changed", "no-change"] },
    subject: {
      type: "string",
      pattern: "^[a-z]+(\\([^)]+\\))?!?: \\S",
      maxLength: 100,
      description: "a conventional commit subject, e.g. refactor(findings): fold parseId copies into lib/api/ids",
    },
    changes: { type: "array", items: { type: "string" }, description: "one bullet per concept, each opening on the operation" },
    behavior: { type: "string", description: "the tests and checks that show behavior is unchanged, with results" },
    flags: { type: "array", items: { type: "string" }, description: "ids of flags added or tuned in doors/flags.json" },
    notes: { type: "string", description: "what you could not do or verify" },
  },
  required: ["outcome", "subject", "changes", "behavior"],
  additionalProperties: false,
};

/** The item as a session reads it: the report's evidence, then the triage's reason and plan. */
export function itemBlock(entry: PlanEntry): string {
  const { item } = entry;
  const out = [
    "## Your item",
    "",
    `id: ${item.id}`,
    `kind: ${item.kind}`,
    `title: ${item.title}`,
    `files: ${item.files.join(", ") || "(none listed)"}`,
    `size: ${item.size.files} files, ${item.size.lines} lines`,
    "",
    "evidence:",
    ...item.evidence.map((e) => (e.includes("\n") ? "```\n" + e + "\n```" : `- ${e}`)),
  ];
  if (item.fragment) out.push("", "one copy:", "```", item.fragment, "```");
  if (item.fix) out.push("", `suggested fix: ${item.fix}`);
  out.push("", "## Triage", "", `reason: ${entry.reason}`, `plan: ${entry.plan}`);
  return out.join("\n");
}

/** Cleans one item in `worktree`. Returns the session's answer, the session, and whether the worktree changed. */
export async function clean(
  rh: Pick<Rh, "io" | "rec" | "session">,
  { entry, worktree, base }: { entry: PlanEntry; worktree: string; base: string }
): Promise<Changed<CleanAnswer>> {
  const { answer, session } = await rh.session<CleanAnswer>(meta, {
    cwd: worktree,
    base,
    schema: CLEANER_SCHEMA,
    prompt: [itemBlock(entry), "", `The round's report is ${rh.rec.file("report.md")}.`].join("\n"),
    log: `${path.basename(worktree)}.clean`,
  });
  return { answer, session, changed: await hasChanges(rh.io, worktree) };
}

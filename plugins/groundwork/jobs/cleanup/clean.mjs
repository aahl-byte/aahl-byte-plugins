// Cleans one real item in its own worktree.
import { sessionJob, stop } from "../../lib/harness.mjs";
import { hasChanges } from "../../lib/rh.mjs";

export const meta = {
  id: "cleanup.clean",
  why: "Fixes one leak in a fresh no-shell session, so no item inherits another's context.",
  needs: ["entry", "worktree", "base"],
  gives: "clean",
  effects: ["writes:<worktree>", "writes:<worktree>/doors/flags.json", "runs:role tools in <worktree>"],
  brief: "cleanup-clean",
  session: { role: "cleanup", model: "opus", effort: "high", timeoutMin: 120 },
};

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
export function itemBlock(entry) {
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

export default sessionJob({
  ...meta,
  gateEnv: true,
  schema: CLEANER_SCHEMA,
  prompt: ({ entry }, { rec }) => [itemBlock(entry), "", `The round's report is ${rec.file("report.md")}.`].join("\n"),
  async result(answer, { worktree }, { io }, session) {
    const value = { ...answer, session };
    if (!answer) return stop("clean-failed", { keep: true, value });
    const changed = await hasChanges(io, worktree);
    if (answer.outcome === "no-change" || !changed) return stop("no-change", { keep: changed, value });
    return value;
  },
});

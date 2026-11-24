// Builds one class's fix in its own worktree.
import fs from "node:fs";
import path from "node:path";
import { sessionJob, stop } from "../../lib/harness.mjs";
import { PLUGIN, hasChanges } from "../../lib/rh.mjs";

export const meta = {
  id: "tune.build",
  why: "Writes the fix for one mistake class, proven against the class's own violation.",
  needs: ["cls", "pending", "worktree", "base", "failure"],
  gives: "build",
  effects: ["writes:<worktree>", "runs:role tools in <worktree>"],
  brief: "tune-build",
  session: { role: "dev", model: "opus", effort: "xhigh", timeoutMin: 120 },
};

const { $schema, title, description, ...BUILD } = JSON.parse(fs.readFileSync(path.join(PLUGIN, "schemas", "build.schema.json"), "utf8"));

/** The build schema for one class: its id pinned, so the answer can't name another class. */
export function buildSchema(id) {
  const s = structuredClone(BUILD);
  s.properties.class = { const: id };
  return s;
}

function classBlock(cls, pending) {
  const byKey = new Map(pending.map((o) => [o.key, o]));
  return [
    "## Your class",
    "",
    `id: ${cls.id}`,
    `summary: ${cls.summary}`,
    `fix: ${cls.fix.kind}`,
    `why this kind: ${cls.fix.why}`,
    `plan: ${cls.fix.plan}`,
    "",
    "## Its misses",
    "",
    ...cls.observations.map((k) => `- ${k === cls.fixture ? "(the fixture) " : ""}${JSON.stringify(byKey.get(k))}`),
  ].join("\n");
}

export default sessionJob({
  ...meta,
  gateEnv: true,
  schema: ({ cls }) => buildSchema(cls.id),
  prompt: ({ cls, pending }) => classBlock(cls, pending),
  async result(answer, { worktree }, { io }, session) {
    const value = { ...answer, session };
    if (!answer) return stop("build-failed", { keep: true, value });
    const changed = await hasChanges(io, worktree);
    if (answer.outcome === "question") return stop("question", { keep: changed, value });
    if (answer.outcome === "no-change" || !changed) return stop("no-change", { keep: changed, value });
    return value;
  },
});

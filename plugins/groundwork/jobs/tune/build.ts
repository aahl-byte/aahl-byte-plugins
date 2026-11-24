// Builds one class's fix in its own worktree.
import { hasChanges, schema } from "../../lib/rh.ts";
import type { Changed, JobMeta, Rh, Wt } from "../../lib/types.ts";
import type { BuildAnswer, MistakeClass, Observation } from "../../lib/tune/types.ts";

export const meta = {
  id: "tune.build",
  why: "Writes the fix for one mistake class, proven against the class's own violation.",
  effects: ["writes:<worktree>", "runs:role tools in <worktree>"],
  brief: "tune-build",
  session: { role: "dev", model: "opus", effort: "xhigh", timeoutMin: 120 },
} satisfies JobMeta;

/** The build schema for one class: its id pinned, so the answer can't name another class. */
export function buildSchema(id: string) {
  const s = schema("build");
  s.properties.class = { const: id };
  return s;
}

function classBlock(cls: MistakeClass, pending: Observation[]): string {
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

const failureBlock = (failure: string) =>
  ["", "## The last attempt failed", "", "Its changes are still in this worktree. Fix them so the check below passes.", "", "```", failure, "```"].join("\n");

/** Builds one class's fix in `wt`. Returns the session's answer, the session, and whether the worktree changed. */
export async function build(
  rh: Pick<Rh, "io" | "session">,
  { cls, pending, wt, base, failure, attempt }: { cls: MistakeClass; pending: Observation[]; wt: Wt; base: string; failure: string | null; attempt: number }
): Promise<Changed<BuildAnswer>> {
  const { answer, session } = await rh.session<BuildAnswer>(meta, {
    cwd: wt.path,
    base,
    schema: buildSchema(cls.id),
    prompt: [classBlock(cls, pending), failure ? failureBlock(failure) : ""].join("\n"),
    log: `${wt.branch}.build-${attempt}`,
  });
  return { answer, session, changed: await hasChanges(rh.io, wt.path) };
}

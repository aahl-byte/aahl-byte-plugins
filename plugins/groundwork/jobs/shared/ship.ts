// Ships a worktree's change: commits it, then opens a PR into prBase, or for a repo with no remote keeps the commit on
// its branch for a local merge; a fix round adds a commit to the same PR or branch.
import { MINUTE, must, tail } from "../../lib/rh.ts";
import { closePr, commentOnPr } from "./review.ts";
import { mergeWhenGreen } from "./merge.ts";
import type { Change, JobMeta, Merged, Rh, Wt } from "../../lib/types.ts";

export const meta = {
  id: "ship",
  why: "Turns a gated worktree into a PR, so a reviewer, a person or the evaluator judges it before it merges.",
  effects: ["git:commit", "git:push", "gh:pr-create"],
} satisfies JobMeta;

/** Commits everything in the worktree and pushes its branch. Throws when a step fails. */
async function commitAndPush(rh: Pick<Rh, "io" | "cfg">, wt: Wt, subject: string, bullets: string[]): Promise<void> {
  const opts = { cwd: wt.path, timeoutMs: 10 * MINUTE };
  await must(rh.io, "git", ["add", "-A"], opts);
  await must(rh.io, "git", ["commit", "-m", subject, ...(bullets.length ? ["-m", bullets.map((b) => `- ${b}`).join("\n")] : [])], opts);
  // The harness has run the gate already; git.pushEnv lets the repo's own pre-push hook stand down for its push.
  await must(rh.io, "git", ["push", "-u", "origin", wt.branch], { ...opts, env: rh.cfg.git?.pushEnv });
}

/** Returns the PR's URL. Throws when any step fails, leaving the steps before it done. */
export async function ship(
  rh: Pick<Rh, "io" | "cfg">,
  { wt, prBase, change: { subject, bullets, body } }: { wt: Wt; prBase: string; change: Change }
): Promise<string> {
  await commitAndPush(rh, wt, subject, bullets);
  const pr = await must(rh.io, "gh", ["pr", "create", "--base", prBase, "--head", wt.branch, "--title", subject, "--body", body], { cwd: wt.path, timeoutMs: 10 * MINUTE });
  return tail(pr.stdout, 1).trim();
}

/** Commits a fix round's changes and pushes them onto the worktree's open PR. Throws when a step fails. */
export async function pushFix(rh: Pick<Rh, "io" | "cfg">, { wt, subject, bullets }: { wt: Wt; subject: string; bullets: string[] }): Promise<void> {
  await commitAndPush(rh, wt, subject, bullets);
}

/** The id a locally shipped change goes by in place of a PR's URL. */
export const LOCAL = "local:";

/**
 * Where a change goes and how it is reviewed and merged, from git.ship: GitHub PRs, or a branch merged into the base
 * in the main checkout. A local change has no PR to comment on or close, so its verdicts stay in the round's records
 * and an unmerged branch is left as it is.
 */
export interface ShipTarget {
  mode: "github" | "local";
  open(wt: Wt, change: Change): Promise<string>;
  pushFix(wt: Wt, subject: string, bullets: string[]): Promise<void>;
  comment(pr: string, cwd: string, body: string): Promise<void>;
  close(pr: string, cwd: string, why: string): Promise<void>;
  merge(pr: string, cwd: string): Promise<Merged>;
}

export function shipTarget(rh: Pick<Rh, "io" | "cfg" | "repo">, prBase: string): ShipTarget {
  if (rh.cfg.git?.ship !== "local") {
    return {
      mode: "github",
      open: (wt, change) => ship(rh, { wt, prBase, change }),
      pushFix: (wt, subject, bullets) => pushFix(rh, { wt, subject, bullets }),
      comment: (pr, cwd, body) => commentOnPr(rh, { pr, cwd, body }),
      close: (pr, cwd, why) => closePr(rh, { pr, cwd, why }),
      merge: (pr, cwd) => mergeWhenGreen(rh, { pr, cwd }),
    };
  }
  return {
    mode: "local",
    async open(wt, { subject, bullets }) {
      await commit(rh, wt, subject, bullets);
      return `${LOCAL}${wt.branch}`;
    },
    pushFix: (wt, subject, bullets) => commit(rh, wt, subject, bullets),
    comment: async () => {},
    close: async () => {},
    merge: (pr) => mergeLocally(rh, { branch: pr.slice(LOCAL.length), base: prBase }),
  };
}

/** Commits everything in the worktree to its branch, pushing nothing. Throws when a step fails. */
async function commit(rh: Pick<Rh, "io">, wt: Wt, subject: string, bullets: string[]): Promise<void> {
  const opts = { cwd: wt.path, timeoutMs: 10 * MINUTE };
  await must(rh.io, "git", ["add", "-A"], opts);
  await must(rh.io, "git", ["commit", "-m", subject, ...(bullets.length ? ["-m", bullets.map((b) => `- ${b}`).join("\n")] : [])], opts);
}

/**
 * Merges `branch` into `base` with a merge commit, in the main checkout, which must have `base` checked out with no
 * tracked changes; otherwise, or when the merge conflicts, nothing changes and the refusal says why.
 */
async function mergeLocally(rh: Pick<Rh, "io" | "repo">, { branch, base }: { branch: string; base: string }): Promise<Merged> {
  const at = { cwd: rh.repo, timeoutMs: 5 * MINUTE };
  const head = (await rh.io.run("git", ["symbolic-ref", "--short", "HEAD"], at)).stdout.trim();
  if (head !== base) return { ok: false, error: `the main checkout ${rh.repo} has ${head || "a detached HEAD"} checked out, not ${base}` };
  const dirty = (await rh.io.run("git", ["status", "--porcelain", "--untracked-files=no"], at)).stdout.trim();
  if (dirty) return { ok: false, error: `the main checkout ${rh.repo} has uncommitted changes: ${tail(dirty, 5)}` };
  const merged = await rh.io.run("git", ["merge", "--no-ff", "--no-edit", branch], at);
  if (merged.exit === 0) return { ok: true };
  await rh.io.run("git", ["merge", "--abort"], at);
  return { ok: false, error: tail(merged.stderr || merged.stdout, 10) };
}

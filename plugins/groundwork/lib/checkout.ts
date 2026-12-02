// Where a checkout sits: the top of the one holding a directory, and the main checkout its worktrees share.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** The top of the checkout holding `dir`, or `dir` itself outside git. */
export function checkoutRoot(dir: string): string {
  return git(dir, ["rev-parse", "--show-toplevel"]) ?? path.resolve(dir);
}

/** The repo's main checkout, from it or any of its worktrees; `dir` itself outside git. */
export function mainCheckout(dir: string): string {
  const common = git(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return common ? path.dirname(common) : path.resolve(dir);
}

/** The folder git runs hooks from in the checkout at `dir`, honouring core.hooksPath and worktrees. */
export function hooksDir(dir: string): string {
  return path.resolve(dir, git(dir, ["rev-parse", "--git-path", "hooks"]) ?? ".git/hooks");
}

/** git's trimmed output, or null when the command fails or prints nothing. */
export function git(dir: string, args: string[]): string | null {
  try {
    const out = execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 }).trim();
    return out || null;
  } catch {
    return null;
  }
}

/**
 * The tree the checkout holds now, uncommitted and untracked files included, as git's tree id: written through a
 * copy of the index, so the checkout's own index is never touched. With `staged`, the index's own tree.
 */
export function workingTreeId(checkout: string, staged = false): string | null {
  if (staged) return git(checkout, ["write-tree"]);
  const indexPath = git(checkout, ["rev-parse", "--path-format=absolute", "--git-path", "index"]);
  if (!indexPath) return null;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "groundwork-tree-"));
  try {
    const index = path.join(tmp, "index");
    if (fs.existsSync(indexPath)) fs.copyFileSync(indexPath, index);
    const env = { ...process.env, GIT_INDEX_FILE: index };
    if (spawnSync("git", ["add", "-A"], { cwd: checkout, env, stdio: "ignore" }).status !== 0) return null;
    const tree = spawnSync("git", ["write-tree"], { cwd: checkout, env, encoding: "utf8" });
    return tree.status === 0 ? tree.stdout.trim() : null;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

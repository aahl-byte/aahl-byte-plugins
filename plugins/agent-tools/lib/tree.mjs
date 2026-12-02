// The tree a checkout holds now, uncommitted and untracked files included, as git's tree id, so a result can be kept
// for exactly the code it judged.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** The working tree's id, written through a copy of the index so the checkout's own index is never touched; null when git can't say. */
export function workingTreeId(cwd) {
  const at = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-path", "index"], { cwd, encoding: "utf8" });
  if (at.status !== 0) return null;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agent-tools-tree-"));
  try {
    const index = path.join(tmp, "index");
    if (fs.existsSync(at.stdout.trim())) fs.copyFileSync(at.stdout.trim(), index);
    const env = { ...process.env, GIT_INDEX_FILE: index };
    if (spawnSync("git", ["add", "-A"], { cwd, env, stdio: "ignore" }).status !== 0) return null;
    const tree = spawnSync("git", ["write-tree"], { cwd, env, encoding: "utf8" });
    return tree.status === 0 ? tree.stdout.trim() : null;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

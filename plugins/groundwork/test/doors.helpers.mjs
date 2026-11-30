import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DOORS_DIR = path.resolve(import.meta.dirname, "..", "lib", "doors");
export const TEMPLATES_DIR = path.resolve(import.meta.dirname, "..", "templates", "doors");
const FIXTURES = path.join(import.meta.dirname, "fixtures");

/** A throwaway git repo holding a copy of test/fixtures/<name>, so `git ls-files` sees only the fixture. */
export function fixtureRepo(name = "doors", edit = () => {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "groundwork-doors-"));
  fs.cpSync(path.join(FIXTURES, name), dir, { recursive: true });
  edit(dir);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  return dir;
}

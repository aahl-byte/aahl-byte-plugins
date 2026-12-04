import { execFileSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { runCheck, type CheckReport } from "../lib/gate/check.ts";
import type { Config } from "../lib/types.ts";
import { linkProject, tmpDir } from "./helpers.ts";

const git = (repo: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" }).trim();

const steps = (n: number, what: string) => Array.from({ length: n }, (_, i) => `    await page.${what}(${i});`).join("\n");
const spec = (tests: Record<string, string>) =>
  `test.describe("Parts Dashboard", () => {\n${Object.entries(tests).map(([title, body]) => `  test(${JSON.stringify(title)}, async ({ page }) => {\n${body}\n  });`).join("\n\n")}\n});\n`;

const BASE = {
  "shows the row range without claiming a record count": steps(10, "expectRange"),
  "a failed page 2 keeps the reader on page 2": steps(6, "failPage"),
  "sorts by part number": steps(4, "sort"),
};

/** A repo whose main branch holds e2e/parts.spec.ts with BASE's tests, on a feature branch with the spec set to `tests`. */
function changed(tests: Record<string, string>): string {
  const repo = tmpDir();
  git(repo, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, ".gitignore"), ".TODO\n");
  fs.mkdirSync(path.join(repo, "e2e"));
  fs.writeFileSync(path.join(repo, "e2e/parts.spec.ts"), spec(BASE));
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  linkProject(repo, {});
  fs.writeFileSync(path.join(repo, "e2e/parts.spec.ts"), spec(tests));
  return repo;
}

const check = (repo: string, tags?: string[], cfg: Config = {}) => runCheck(repo, cfg, { base: "main", baseRef: "main", steps: ["testsKept"], tags });
const messages = (r: CheckReport) => (r.steps[0].failures ?? []).map((f) => f.message);
const without = (title: string) => Object.fromEntries(Object.entries(BASE).filter(([t]) => t !== title));

test("a test rewritten under its old title fails testsKept, naming the test", async () => {
  const repo = changed({ ...BASE, "shows the row range without claiming a record count": steps(12, "pageToBoundary") });
  assert.deepEqual(messages(await check(repo)), [
    'the change rewrites a test under the old title: "Parts Dashboard > shows the row range without claiming a record count" (e2e/parts.spec.ts)',
  ]);
});

test("a removed test fails testsKept, and the test-move tag passes it", async () => {
  const repo = changed(without("a failed page 2 keeps the reader on page 2"));
  assert.deepEqual(messages(await check(repo)), ['the change removes a test the base had: "Parts Dashboard > a failed page 2 keeps the reader on page 2" (e2e/parts.spec.ts)']);
  assert.equal((await check(repo, ["test-move"])).ok, true);
});

test("test-move passes a removal but not a rewrite under the old title", async () => {
  const repo = changed({ ...without("a failed page 2 keeps the reader on page 2"), "sorts by part number": steps(9, "filter") });
  assert.deepEqual(messages(await check(repo, ["test-move"])), ['the change rewrites a test under the old title: "Parts Dashboard > sorts by part number" (e2e/parts.spec.ts)']);
});

test("a new test, a renamed title, a small edit and a test moved to another file all pass", async () => {
  const renamed = { ...without("shows the row range without claiming a record count"), "pages to the boundary without an empty state": steps(12, "pageToBoundary") };
  assert.equal((await check(changed({ ...renamed, "a new test": steps(3, "x") }))).ok, true);
  assert.equal((await check(changed({ ...BASE, "sorts by part number": steps(5, "sort") }))).ok, true);
  const moved = changed(without("sorts by part number"));
  fs.writeFileSync(path.join(moved, "e2e/sorting.spec.ts"), spec({ "sorts by part number": steps(4, "sort") }));
  assert.equal((await check(moved)).ok, true);
});

test("a deleted test file loses its tests", async () => {
  const repo = changed(BASE);
  fs.rmSync(path.join(repo, "e2e/parts.spec.ts"));
  const [m] = messages(await check(repo));
  assert.match(m, /^the change removes 3 tests the base had:/);
});

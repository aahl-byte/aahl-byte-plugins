import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { lockStates } from "../lib/lock.ts";
import { groundwork } from "../lib/rh.ts";
import { runSuite, suiteFix, verdict } from "../lib/tests/suites.ts";
import type { Config } from "../lib/types.ts";
import { PLUGIN, linkProject, tmpDir } from "./helpers.ts";

const [node, cli] = groundwork();
const LINGERER = path.join(PLUGIN, "test/fixtures/lingerer.mjs");
/** A program that records its pid and its child's pid in `file`, then runs until killed. */
const lingerer = (file: string) => [node, LINGERER, file];
const pidsIn = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map(Number) : []);
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function until(check: () => boolean, ms: number, what: string) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out waiting for ${what}`);
}

function gitRepo(): string {
  const repo = tmpDir();
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, ".gitignore"), ".TODO\n");
  git("add", ".gitignore");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init");
  linkProject(repo);
  return repo;
}

test("a command under the lock with --timeout-sec has its whole process group stopped at the timeout and exits 124", async () => {
  const pids = path.join(tmpDir(), "cmd.pids");
  const started = Date.now();
  const r = spawnSync(node, [cli, "lock", "heavy", "--shared", "--timeout-sec", "1", "--", ...lingerer(pids)], { encoding: "utf8" });
  assert.equal(r.status, 124, r.stderr);
  assert.match(r.stderr, /ran past its 1 s timeout/);
  assert.ok(Date.now() - started < 15_000);
  await until(() => pidsIn(pids).length === 2 && pidsIn(pids).every((p) => !alive(p)), 3000, "the command and its child to stop");
});

test("the timeout counts from when the lock is held, so a wait for it never uses the command's time up", async () => {
  const release = path.join(tmpDir(), "release");
  const holder = spawn(node, [cli, "lock", "heavy", "--", node, "-e", `setInterval(() => require("fs").existsSync(${JSON.stringify(release)}) && process.exit(0), 20)`], { stdio: "ignore" });
  const holderDone = new Promise((r) => holder.on("exit", r));
  await until(() => lockStates().some((s) => s.holders.length > 0), 5000, "the exclusive holder");
  const timed = spawn(node, [cli, "lock", "heavy", "--shared", "--timeout-sec", "1", "--", node, "-e", "setTimeout(() => {}, 600)"], { stdio: "ignore" });
  const exit = new Promise<number | null>((r) => timed.on("exit", r));
  await new Promise((r) => setTimeout(r, 1500));
  fs.writeFileSync(release, "");
  assert.equal(await exit, 0);
  await holderDone;
});

test("a suite run's process group ends with the groundwork process that started it, SIGKILL included", async () => {
  const repo = gitRepo();
  const pids = path.join(tmpDir(), "suite.pids");
  const cfg: Config = { commands: { e2e: lingerer(pids) }, tests: { suites: { e2e: { junit: "out/e2e.xml" } } } };
  const script = path.join(tmpDir(), "run.ts");
  fs.writeFileSync(script, `import { runSuite } from ${JSON.stringify(path.join(PLUGIN, "lib/tests/suites.ts"))};\nawait runSuite(${JSON.stringify(repo)}, ${JSON.stringify(cfg)}, "e2e");`);
  const runner = spawn(node, [script], { stdio: "ignore" });
  await until(() => pidsIn(pids).length === 2, 10_000, "the suite to start");
  process.kill(runner.pid!, "SIGKILL");
  await until(() => pidsIn(pids).every((p) => !alive(p)), 10_000, "the suite to stop");
});

test("a light suite's file run, which takes no lock, is still stopped whole at its timeout", async () => {
  const repo = gitRepo();
  const pids = path.join(tmpDir(), "suite.pids");
  const cfg: Config = { commands: { test: lingerer(pids) }, tests: { suites: { test: { junit: "out/junit.xml", timeoutSec: 1, light: true, files: ["sh", "-c", 'exec "$0" "$1" "$2"', ...lingerer(pids)] } } } };
  const r = await runSuite(repo, cfg, "test", undefined, "stderr", { files: ["a.test.ts"] });
  assert.equal(r.timedOut, true);
  await until(() => pidsIn(pids).every((p) => !alive(p)), 3000, "the suite to stop");
});

test("a suite run past its timeout is stopped whole and recorded as timed out, which blocks the gate", async () => {
  const repo = gitRepo();
  const pids = path.join(tmpDir(), "suite.pids");
  const cfg: Config = { commands: { e2e: lingerer(pids) }, tests: { suites: { e2e: { junit: "out/e2e.xml", timeoutSec: 1 } } } };
  const r = await runSuite(repo, cfg, "e2e", undefined, "stderr");
  assert.equal(r.timedOut, true);
  assert.equal(verdict(r), "timed-out");
  assert.match(suiteFix(r), /tests\.suites\.e2e\.timeoutSec/);
  await until(() => pidsIn(pids).every((p) => !alive(p)), 3000, "the suite to stop");
});

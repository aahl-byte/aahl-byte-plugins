import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { assess } from "../lib/adopt/assess.ts";
import { doctor } from "../lib/adopt/doctor.ts";
import { TODO_MARK, configText } from "../lib/adopt/init.ts";
import { installHooks, installRecords, installRules, installTiming, partsOn } from "../lib/adopt/install.ts";
import { runSuite } from "../lib/tests/suites.ts";
import { parseJsonc } from "../lib/config.ts";
import type { Config } from "../lib/types.ts";
import { storePath } from "../lib/store.ts";
import { PLUGIN, linkProject, tmpDir } from "./helpers.ts";

/** A Next.js repo with vitest, Playwright, its own wt and check scripts, and origin/main beside origin/staging. */
function nextRepo(): string {
  const repo = tmpDir();
  const write = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), text);
  };
  write(
    "package.json",
    JSON.stringify({
      scripts: { build: "next build", lint: "eslint", test: "vitest run", e2e: "playwright test -c e2e/playwright.config.ts", wt: "node scripts/wt.mjs" },
      dependencies: { next: "15" },
      devDependencies: { vitest: "3", "@playwright/test": "1", typescript: "5" },
    }),
  );
  write("package-lock.json", "{}");
  write("tsconfig.json", "{}");
  write("e2e/playwright.config.ts", "");
  write("scripts/wt.mjs", "");
  write("scripts/check.mjs", "");
  write(".gitignore", ".env*\n.TODO\n");
  write(".env.local", "SECRET=1\n");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("update-ref", "refs/remotes/origin/staging", "HEAD");
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  linkProject(repo);
  return repo;
}

function writeConfig(repo: string, text: string): void {
  fs.writeFileSync(storePath(repo, "config.jsonc"), text);
}

/** A suite command that passes one test and writes its JUnit report to `junit`. */
export const passingSuite = (junit: string): string[] => [
  process.execPath,
  "-e",
  `const fs=require("fs");fs.mkdirSync(require("path").dirname(${JSON.stringify(junit)}),{recursive:true});fs.writeFileSync(${JSON.stringify(junit)},'<testsuite><testcase classname="a" name="b" time="0.01"/></testsuite>');if(process.env.GROUNDWORK_TIMELINE)fs.appendFileSync(process.env.GROUNDWORK_TIMELINE,JSON.stringify({name:"b",cat:"test",start:Date.now()-10,end:Date.now(),worker:"w0",slot:0})+"\\n");`,
];

const settled = (text: string) => text.split("\n").filter((l) => !l.trim().startsWith(TODO_MARK)).join("\n");

test("assess reads the stack, commands, runners and the repo's own scripts from its files", () => {
  const a = assess(nextRepo());
  assert.deepEqual(a.stack, { language: "typescript", framework: "next", packageManager: "npm" });
  assert.deepEqual(a.commands, {
    install: ["npm", "ci"],
    build: ["npm", "run", "build"],
    typecheck: null,
    lint: ["npm", "run", "lint"],
    test: ["npm", "test"],
    testRelated: ["npx", "vitest", "related", "--run"],
    e2e: ["npm", "run", "e2e"],
  });
  assert.deepEqual(a.tests, { unit: "vitest", e2e: "playwright", e2eConfig: "e2e/playwright.config.ts", e2eSpecDir: "e2e" });
  assert.equal(a.git.defaultBase, "origin/main");
  assert.equal(a.existing.worktrees, "scripts/wt.mjs");
  assert.equal(a.existing.gate, "scripts/check.mjs");
  assert.deepEqual(a.envFiles, [".env.local"]);
  assert.ok(a.todo.some((t) => t.includes("origin/staging exists beside origin/main")));
});

test("init's config parses, points run at the repo's own scripts, and marks each guess TODO", () => {
  const text = configText(assess(nextRepo()));
  const cfg = parseJsonc(text) as Config;
  assert.deepEqual(cfg.gate?.run, ["node", "scripts/check.mjs"]);
  assert.deepEqual(cfg.worktrees?.run?.new, ["node", "scripts/wt.mjs", "new", "{name}", "--base", "{base}"]);
  assert.deepEqual(cfg.commands?.typecheck, ["npx", "tsc", "--noEmit"]);
  assert.equal(cfg.rules, undefined);
  const todos = text.split("\n").filter((l) => l.trim().startsWith(TODO_MARK));
  assert.ok(todos.some((t) => t.includes("typecheck")));
  assert.ok(todos.some((t) => t.includes("origin/staging also exists")));
  assert.ok(todos.some((t) => t.includes("confirm scripts/wt.mjs")));
  assert.ok(text.split("\n").every((l) => l.length <= 100), "every line fits in 100 columns");
});

test("install makes the store's record folders, and a rerun keeps them", () => {
  const repo = nextRepo();
  const folders = ["observations", "rounds", "timings", "cache"].map((f) => storePath(repo, f));
  assert.deepEqual(installRecords(repo), folders.map((p) => ({ path: p, did: "wrote" })));
  assert.ok(folders.every((f) => fs.existsSync(f)));
  assert.deepEqual(installRecords(repo), folders.map((p) => ({ path: p, did: "kept" })));
  assert.equal(fs.readFileSync(path.join(repo, ".gitignore"), "utf8"), ".env*\n.TODO\n");
});

test("install makes the store's rules folders only when the config has a rules section", () => {
  const repo = nextRepo();
  assert.deepEqual(partsOn({}), ["records"]);
  assert.deepEqual(partsOn({ rules: {} }), ["records", "rules"]);
  assert.deepEqual(partsOn({ gate: { prePush: ["test"] } }), ["records", "hooks"]);
  assert.deepEqual(installRules(repo).map((s) => s.did), ["wrote", "wrote"]);
  assert.ok(fs.existsSync(storePath(repo, "rules")) && fs.existsSync(storePath(repo, "baselines")));
  assert.ok(!fs.existsSync(storePath(repo, "baselines/.gitkeep")));
  assert.deepEqual(installRules(repo).map((s) => s.did), ["kept", "kept"]);
});

test("doctor: no config, unsettled TODOs, and a settled install that runs the repo's own scripts", async () => {
  const repo = nextRepo();
  assert.deepEqual(doctor(repo).parts, [{ part: "config", state: "broken", fix: "run groundwork init, or /groundwork:adopt" }]);

  const text = configText(assess(repo));
  writeConfig(repo, text);
  const fresh = doctor(repo);
  assert.equal(fresh.ok, false);
  assert.match(fresh.parts[0].fix ?? "", /settle the 7 TODOs/);
  assert.equal(fresh.parts.find((p) => p.part === "records")?.state, "broken");

  const cfg = parseJsonc(settled(text)) as Config;
  cfg.commands = { ...cfg.commands, test: passingSuite("test-results/junit-vitest.xml"), e2e: passingSuite("test-results/junit-e2e.xml") };
  writeConfig(repo, JSON.stringify(cfg));
  installRecords(repo);
  installHooks(repo, cfg);
  installTiming(repo);
  await runSuite(repo, cfg, "test");
  await runSuite(repo, cfg, "e2e");
  const done = doctor(repo);
  assert.equal(done.ok, true, JSON.stringify(done.parts));
  const state = Object.fromEntries(done.parts.map((p) => [p.part, p.state]));
  assert.deepEqual(state, {
    config: "on",
    commands: "on",
    worktrees: "on",
    gate: "on",
    "pre-push hook": "on",
    timing: "on",
    tests: "on",
    rules: "off",
    guard: "off",
    doors: "off",
    cleanup: "off",
    observe: "off",
    records: "on",
  });
});

test("doctor: gate without run is on, rules and guard report on or off, and a prePush of non-suite steps is on", () => {
  const repo = nextRepo();
  installRecords(repo);
  installRules(repo);
  const cfg: Config = { commands: { test: ["npm", "test"] }, gate: { prePush: ["lint"] }, rules: {}, guard: {}, observe: {} };
  writeConfig(repo, JSON.stringify(cfg));
  installHooks(repo, cfg);
  const byPart = Object.fromEntries(doctor(repo).parts.map((p) => [p.part, p]));
  assert.equal(byPart.gate.state, "on");
  assert.match(byPart.gate.detail ?? "", /groundwork check/);
  assert.equal(byPart["pre-push hook"].state, "on");
  assert.equal(byPart.rules.state, "on");
  assert.equal(byPart.guard.state, "on");
  assert.equal(byPart.observe.state, "on");
  assert.equal(byPart.records.state, "on");
});

test("doctor: a command naming a missing package script, or a run naming a missing file, is broken", () => {
  const repo = nextRepo();
  writeConfig(repo, JSON.stringify({ commands: { typecheck: ["npm", "run", "typecheck"] }, gate: { run: ["node", "scripts/gone.mjs"] } }));
  const byPart = Object.fromEntries(doctor(repo).parts.map((p) => [p.part, p]));
  assert.match(byPart.commands.fix ?? "", /package script "typecheck", which package.json lacks/);
  assert.match(byPart.gate.fix ?? "", /scripts\/gone.mjs, which does not exist/);
});

test("doctor: worktrees run on groundwork wt unless run names the repo's own, and sharedDeps needs an install command", () => {
  const repo = nextRepo();
  writeConfig(repo, JSON.stringify({ worktrees: { base: "origin/main" } }));
  assert.equal(doctor(repo).parts.find((p) => p.part === "worktrees")?.detail, "groundwork wt, from origin/main");
  writeConfig(repo, JSON.stringify({ worktrees: { sharedDeps: true } }));
  assert.match(doctor(repo).parts.find((p) => p.part === "worktrees")?.fix ?? "", /sharedDeps needs commands.install/);
});

test("the CLI's init writes the config once and refuses a second time", () => {
  const repo = nextRepo();
  const cli = (...args: string[]) => spawnSync(process.execPath, [path.join(PLUGIN, "bin/groundwork.mjs"), ...args], { cwd: repo, encoding: "utf8" });
  const first = cli("init");
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, new RegExp(`wrote ${storePath(repo, "config.jsonc").replace(/\./g, "\\.")}; settle each TODO`));
  assert.ok(fs.existsSync(storePath(repo, "config.jsonc")));
  assert.ok(!fs.existsSync(path.join(repo, ".groundwork/config.jsonc")));
  const second = cli("init");
  assert.equal(second.status, 1);
  assert.match(second.stderr, /exists; edit it, or delete it/);
  assert.equal(cli("doctor").status, 1);
});

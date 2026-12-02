import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { assess } from "../lib/adopt/assess.ts";
import { doctor } from "../lib/adopt/doctor.ts";
import { TODO_MARK, configText } from "../lib/adopt/init.ts";
import { installDoors, installHooks, installRecords, installRules, installTiming, partsOn } from "../lib/adopt/install.ts";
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
  git("remote", "add", "origin", "https://example.invalid/repo.git");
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
  assert.deepEqual(a.tests, { unit: "vitest", unitConfig: null, e2e: "playwright", e2eConfig: "e2e/playwright.config.ts", e2eSpecDir: "e2e" });
  assert.equal(a.git.defaultBase, "origin/main");
  assert.equal(a.existing.worktrees, "scripts/wt.mjs");
  assert.equal(a.existing.gate, "scripts/check.mjs");
  assert.deepEqual(a.envFiles, [".env.local"]);
  assert.ok(a.todo.some((t) => t.includes("origin/staging exists beside origin/main")));
});

/** A repo whose unit tests run on Jest, with `files` committed beside its package.json. */
function jestRepo(testScript: string, files: Record<string, string>, jestKey?: object): string {
  const repo = tmpDir();
  const pkg = { scripts: { test: testScript }, devDependencies: { jest: "30" }, ...(jestKey ? { jest: jestKey } : {}) };
  for (const [rel, text] of Object.entries({ "package.json": JSON.stringify(pkg), ".gitignore": ".TODO\n", ...files })) {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), text);
  }
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init");
  linkProject(repo);
  return repo;
}

const JEST_TEST_FILES = {
  "a.test.ts": "",
  "lib/b.test.ts": "",
  ".config/c.test.ts": "",
  "lib/d.spec.ts": "",
  "e2e/e.test.ts": "",
  ".claude/worktrees/x/f.test.ts": "",
};

test("assess finds git hooks where git runs them: an absolute core.hooksPath, and the main repo's from a worktree", () => {
  const repo = nextRepo();
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "ignore" });
  const hook = (dir: string, name: string) => (fs.mkdirSync(dir, { recursive: true }), fs.writeFileSync(path.join(dir, name), "#!/bin/sh\n"));

  hook(path.join(repo, ".git/hooks"), "pre-push");
  const tree = path.join(tmpDir(), "tree");
  git("worktree", "add", "-q", "--detach", tree);
  assert.deepEqual(assess(tree).hooks.git.hooks, ["pre-push"]);

  const shared = path.join(repo, "scripts/git-hooks");
  hook(shared, "pre-commit");
  git("config", "core.hooksPath", shared);
  assert.deepEqual(assess(repo).hooks.git, { hooksPath: "scripts/git-hooks", hooks: ["pre-commit"] });
});

test("assess counts the files Jest selects, less its ignores, and reads reporters from its config or its script", () => {
  const config = [
    "export default {",
    "  testMatch: ['**/*.test.ts', '**/*.test.tsx'],",
    "  testPathIgnorePatterns: [",
    "    '/node_modules/',",
    "    '/e2e/',",
    "    // the harness's worktrees hold other branches' tests",
    "    '<rootDir>/.claude/worktrees/',",
    "  ],",
    "  transformIgnorePatterns: ['^.+\\\\.module\\\\.(css|sass|scss)$'],",
    "};",
  ].join("\n");
  const viaScript = assess(jestRepo("jest --reporters=default --reporters=jest-junit", { ...JEST_TEST_FILES, "jest.config.ts": config }));
  assert.deepEqual([viaScript.tests.unit, viaScript.tests.unitConfig], ["jest", "jest.config.ts"]);
  assert.equal(viaScript.testCosts.unitFiles, 3);
  assert.deepEqual(viaScript.testCosts.junit.unit, true);
  assert.deepEqual(viaScript.testCosts.timeline.unit, false);
  assert.deepEqual(viaScript.commands.testRelated, ["npx", "jest", "--ci", "--passWithNoTests", "--findRelatedTests"]);
  assert.ok(viaScript.todo.some((t) => t.startsWith("jest.config.ts lacks a JUnit or groundwork timeline reporter")));

  const reporters = { reporters: ["default", "jest-junit", "<rootDir>/.groundwork/timing/jest.mjs"] };
  const viaKey = assess(jestRepo("jest", JEST_TEST_FILES, reporters));
  assert.equal(viaKey.tests.unitConfig, "package.json");
  assert.deepEqual([viaKey.testCosts.junit.unit, viaKey.testCosts.timeline.unit], [true, true]);
  assert.equal(viaKey.testCosts.unitFiles, 6, "Jest's default testMatch takes every .test and .spec file, dot folders too");
});

test("init tells a Jest repo how to add jest-junit and groundwork's Jest reporter", () => {
  const text = configText(assess(jestRepo("jest", { ...JEST_TEST_FILES, "jest.config.js": "module.exports = {};" })));
  assert.match(text, /"test": \{ "junit": "test-results\/junit-jest\.xml" \}/);
  assert.match(text, /Jest: npm i -D jest-junit, then in jest\.config\.js set reporters/);
  assert.match(text, /"<rootDir>\/\.groundwork\/timing\/jest\.mjs"\]/);
  assert.ok(text.split("\n").some((l) => l.includes(TODO_MARK) && l.includes("add the reporters above to jest")));
  assert.ok(text.split("\n").every((l) => l.length <= 100), "every line fits in 100 columns");
});

/** The config with the commented-out `key` section uncommented, as a person opting in would. */
function optIn(text: string, key: string): string {
  const lines = text.split("\n");
  const start = lines.indexOf(`  // ${JSON.stringify(key)}: {`);
  const end = lines.indexOf("  // },", start);
  assert.ok(start >= 0 && end > start, `${key} is written commented out`);
  return lines.map((l, i) => (i >= start && i <= end ? l.replace(/^ {2}\/\/ /, "  ") : l)).join("\n");
}

test("init's config parses, points run at the repo's own scripts, and marks each guess TODO", () => {
  const text = configText(assess(nextRepo()));
  const cfg = parseJsonc(text) as Config;
  assert.deepEqual(cfg.gate?.run, ["node", "scripts/check.mjs"]);
  assert.deepEqual(cfg.gate?.steps, ["rules", "ratchet", "testCost", "typecheck", "lint", "testRelated"]);
  assert.deepEqual(cfg.commands?.typecheck, ["npx", "tsc", "--noEmit"]);
  assert.equal(cfg.rules, undefined);
  const todos = text.split("\n").filter((l) => l.trim().startsWith(TODO_MARK));
  assert.ok(todos.some((t) => t.includes("typecheck")));
  assert.ok(todos.some((t) => t.includes("origin/staging also exists")));
  assert.ok(text.split("\n").every((l) => l.length <= 100), "every line fits in 100 columns");
});

test("init writes worktrees commented out under a TODO, and uncommenting it turns them on with their own TODOs", () => {
  const text = configText(assess(nextRepo()));
  assert.equal((parseJsonc(text) as Config).worktrees, undefined);
  assert.ok(text.split("\n").some((l) => l.trim().startsWith(TODO_MARK) && l.includes("worktrees are opt-in")));

  const on = optIn(text, "worktrees");
  assert.deepEqual((parseJsonc(on) as Config).worktrees?.run?.new, ["node", "scripts/wt.mjs", "new", "{name}", "--base", "{base}"]);
  assert.ok(on.split("\n").some((l) => l.trim().startsWith(TODO_MARK) && l.includes("confirm scripts/wt.mjs")));
});

test("install makes the store's record folders and git-ignores the in-repo build cache, and a rerun keeps both", () => {
  const repo = nextRepo();
  const folders = ["observations", "rounds", "timings", "cache"].map((f) => storePath(repo, f));
  assert.deepEqual(installRecords(repo), [...folders.map((p) => ({ path: p, did: "wrote" })), { path: ".gitignore", did: "appended" }]);
  assert.ok(folders.every((f) => fs.existsSync(f)));
  assert.deepEqual(installRecords(repo), [...folders.map((p) => ({ path: p, did: "kept" })), { path: ".gitignore", did: "kept" }]);
  assert.equal(fs.readFileSync(path.join(repo, ".gitignore"), "utf8"), ".env*\n.TODO\n.groundwork/cache/\n");
});

test("install's doors part writes the cleanup configs only while cleanup is on", () => {
  const off = nextRepo();
  assert.equal(installDoors(off, { doors: {} }), 0);
  assert.ok(fs.existsSync(path.join(off, "doors/config.json")));
  assert.ok(!fs.existsSync(path.join(off, "cleanup")));

  const on = nextRepo();
  assert.equal(installDoors(on, { doors: {}, cleanup: {} }), 0);
  assert.ok(fs.existsSync(path.join(on, "cleanup/config.json")));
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
  assert.match(fresh.parts[0].fix ?? "", /settle the 6 TODOs/);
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
    worktrees: "off",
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

test("install writes the span helper and the reporters of the runners the repo uses, and doctor wants those alone", () => {
  const repo = nextRepo();
  writeConfig(repo, JSON.stringify({ tests: { suites: { test: { junit: "test-results/junit-vitest.xml" } } } }));
  assert.deepEqual(installTiming(repo).map((s) => path.basename(s.path)), ["span.mjs", "span.d.mts", "vitest.mjs", "playwright.mjs"]);
  fs.unlinkSync(path.join(repo, ".groundwork/timing/vitest.mjs"));
  assert.match(doctor(repo).parts.find((p) => p.part === "timing")?.fix ?? "", /lacks vitest\.mjs; run groundwork install --part timing/);
  assert.equal(installTiming(repo).find((s) => s.path.endsWith("vitest.mjs"))?.did, "wrote");
  assert.equal(doctor(repo).parts.find((p) => p.part === "timing")?.state, "on");

  const jestOnly = jestRepo("jest", { "a.test.ts": "", "playwright.config.ts": "" });
  assert.deepEqual(installTiming(jestOnly).map((s) => path.basename(s.path)), ["span.mjs", "span.d.mts", "jest.mjs"], "a Playwright config without the dependency runs nothing");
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
  assert.match(second.stderr, /exists; edit it, or rerun with --redetect/);
  assert.equal(cli("doctor").status, 1);
});

test("a local-only repo: its own main is the base, its gate runs before each commit, and install and doctor see that hook", () => {
  const repo = jestRepo("jest", { "a.test.ts": "", "package-lock.json": "{}" });
  const a = assess(repo);
  assert.deepEqual([a.git.remote, a.git.defaultBase], [false, "main"]);
  const cfg = parseJsonc(settled(configText(a))) as Config;
  assert.deepEqual([cfg.gate?.base, cfg.gate?.prePush, cfg.gate?.hookBlocks], ["main", undefined, 0]);
  assert.deepEqual(cfg.gate?.preCommit, cfg.gate?.steps, "the commit hook runs the gate's steps on what is staged");
  writeConfig(repo, JSON.stringify(cfg));
  assert.ok(partsOn(cfg).includes("hooks"));
  assert.deepEqual(installHooks(repo, cfg).map((s) => [s.path, s.did]), [[".git/hooks/pre-commit", "wrote"]]);
  assert.match(fs.readFileSync(path.join(repo, ".git/hooks/pre-commit"), "utf8"), /^exec groundwork check --staged$/m);
  assert.equal(doctor(repo).parts.find((p) => p.part === "pre-commit hook")?.state, "on");
  assert.ok(a.todo.some((t) => /no remote, so nothing is pushed; install writes a pre-commit hook/.test(t)));
});

test("a Playwright dependency with no Playwright config is no e2e runner: no reporter or timeout findings", () => {
  const repo = jestRepo("jest", { "a.test.ts": "" });
  const pkg = JSON.parse(fs.readFileSync(path.join(repo, "package.json"), "utf8"));
  fs.writeFileSync(path.join(repo, "package.json"), JSON.stringify({ ...pkg, devDependencies: { ...pkg.devDependencies, "@playwright/test": "1" } }));
  const a = assess(repo);
  assert.equal(a.tests.e2e, null);
  assert.ok(!a.todo.some((f) => /playwright|e2e config/i.test(f)), a.todo.join("\n"));
});

test("worktrees.sessionHooks false keeps Claude's worktrees as Claude makes them: install adds no worktree hooks", () => {
  const repo = jestRepo("jest", {});
  const cfg: Config = { worktrees: { sessionHooks: false } };
  assert.deepEqual(installHooks(repo, cfg), []);
  assert.ok(!fs.existsSync(path.join(repo, ".claude/settings.json")));
  assert.equal(installHooks(repo, { worktrees: {} })[0].path, ".claude/settings.json");
});

test("init --redetect writes the config afresh and carries the consumers section over untouched", async () => {
  const { initCommand } = await import("../lib/adopt/cli.ts");
  const repo = nextRepo();
  const consumers = { devpipe: { stages: { build: { model: "opus" } }, anything: [1, "two", null] } };
  writeConfig(repo, JSON.stringify({ commands: { test: ["old"] }, consumers }));
  assert.equal(await initCommand(["--repo", repo]), 1, "an existing config is refused without --redetect");
  assert.equal(await initCommand(["--repo", repo, "--redetect"]), 0);
  const cfg = parseJsonc(fs.readFileSync(storePath(repo, "config.jsonc"), "utf8")) as Config;
  assert.deepEqual(cfg.consumers, consumers);
  assert.notDeepEqual(cfg.commands?.test, ["old"], "everything groundwork owns is detected again");
});

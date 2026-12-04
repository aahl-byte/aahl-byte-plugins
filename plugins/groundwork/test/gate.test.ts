import { execFileSync, spawnSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { stopHook } from "../lib/gate/cli.ts";
import { describeCheck, runCheck, type CheckReport } from "../lib/gate/check.ts";
import { ledgerFile } from "../lib/observe/ledger.ts";
import { startBaseline } from "../lib/rules/ratchet.ts";
import { loadRules, rulesDir } from "../lib/rules/registry.ts";
import { projectDir } from "../lib/store.ts";
import { groundwork } from "../lib/rh.ts";
import type { Config, GateStep } from "../lib/types.ts";
import { linkProject, readLines, tmpDir } from "./helpers.ts";

const NO_ONLY = `export const rules = [{
  id: "no-focused-tests",
  why: "A focused test skips the rest of the suite.",
  layer: "check",
  kind: "added-lines",
  files: ["**/*.test.ts"],
  match: /\\b(it|test|describe)\\.only\\s*\\(/,
  fix: "remove .only",
  fixtures: { fails: [{ file: "a.test.ts", text: "test.only('x', f)" }], passes: [{ file: "a.test.ts", text: "test('x', f)" }] },
}];
`;

/** Prints the files it is given and fails when one is named bad. */
const LINT = ["node", "-e", "const a = process.argv.slice(1); console.log('linted ' + a.join(' ')); process.exit(a.some((f) => f.includes('bad')) ? 1 : 0)"];

const git = (repo: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" }).trim();

/** A repo whose main branch holds an existing focused test, linked to a store with `cfg` and the no-focused-tests rule. */
function gatedRepo(cfg: Config): string {
  const repo = tmpDir();
  git(repo, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, ".gitignore"), ".TODO\n");
  fs.writeFileSync(path.join(repo, "old.test.ts"), "test.only('old', f)\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  linkProject(repo, cfg);
  fs.mkdirSync(rulesDir(repo), { recursive: true });
  fs.writeFileSync(path.join(rulesDir(repo), "testing.mjs"), NO_ONLY);
  return repo;
}

const check = (repo: string, cfg: Config, steps: GateStep[], files?: string[]) => runCheck(repo, cfg, { base: "main", baseRef: "main", steps, files, output: "stderr" });
const failuresOf = (r: CheckReport, step: GateStep) => r.steps.find((s) => s.step === step)?.failures ?? [];

test("the rules step fails an added line that breaks a rule, names its fix, and leaves lines already on the base alone", async () => {
  const repo = gatedRepo({});
  assert.equal((await check(repo, {}, ["rules"])).ok, true);
  fs.writeFileSync(path.join(repo, "new.test.ts"), "test('fine', f)\ntest.only('new', f)\n");
  const r = await check(repo, {}, ["rules"]);
  assert.equal(r.ok, false);
  assert.deepEqual(r.files, ["new.test.ts"]);
  assert.deepEqual(failuresOf(r, "rules"), [{ rule: "no-focused-tests", file: "new.test.ts", line: 2, message: "adds: test.only('new', f)", fix: "remove .only" }]);
});

test("a baselined rule moves to the ratchet: its old violations pass anywhere and a new one fails", async () => {
  const repo = gatedRepo({});
  await startBaseline(repo, {}, await loadRules(repo), "no-focused-tests");
  fs.renameSync(path.join(repo, "old.test.ts"), path.join(repo, "moved.test.ts"));
  assert.equal((await check(repo, {}, ["rules", "ratchet"])).ok, true);
  fs.writeFileSync(path.join(repo, "new.test.ts"), "test.only('new', f)\n");
  const r = await check(repo, {}, ["rules", "ratchet"]);
  assert.deepEqual(failuresOf(r, "rules"), []);
  assert.deepEqual(failuresOf(r, "ratchet").map((f) => [f.rule, f.file, f.line]), [["no-focused-tests", "new.test.ts", 1]]);
});

test("a fingerprint may hold its count at the merge base, so a baseline lowered elsewhere never fails this branch", async () => {
  const repo = gatedRepo({});
  fs.writeFileSync(path.join(repo, "two.test.ts"), "test.only('two', f)\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "two focused tests");
  await startBaseline(repo, {}, await loadRules(repo), "no-focused-tests");
  git(repo, "checkout", "-q", "-b", "feature");
  fs.writeFileSync(path.join(repo, "feature.ts"), "export const x = 1;\n");

  const baselines = path.join(projectDir(repo), "baselines/testing.json");
  const lowered = JSON.parse(fs.readFileSync(baselines, "utf8"));
  for (const counts of Object.values(lowered.rules["no-focused-tests"]) as { count: number }[]) counts.count = 0;
  fs.writeFileSync(baselines, JSON.stringify(lowered));

  assert.equal((await check(repo, {}, ["ratchet"])).ok, true, "main's two focused tests are allowed by the merge base");
  fs.writeFileSync(path.join(repo, "three.test.ts"), "test.only('three', f)\n");
  const r = await check(repo, {}, ["ratchet"]);
  assert.deepEqual(failuresOf(r, "ratchet").map((f) => f.file), ["three.test.ts"]);
});

test("lint gets only the changed files gate.files lets through, skips with none, and a failure carries its output and fix", async () => {
  const cfg: Config = { commands: { lint: LINT }, gate: { files: { lint: ["**/*.ts"] } } };
  const repo = gatedRepo(cfg);
  fs.writeFileSync(path.join(repo, "notes.md"), "x\n");
  const skipped = await check(repo, cfg, ["lint"]);
  assert.deepEqual([skipped.ok, skipped.steps[0].skipped], [true, "no changed file it reads"]);

  fs.writeFileSync(path.join(repo, "bad.ts"), "x\n");
  const r = await check(repo, cfg, ["lint"]);
  const [f] = failuresOf(r, "lint");
  assert.match(f.message, /exited 1:\nlinted bad\.ts$/);
  assert.equal(f.fix, "fix what lint reports above");
});

test("a step the config cannot run fails with the fix, and the report keeps the configured order", async () => {
  const repo = gatedRepo({});
  fs.writeFileSync(path.join(repo, "a.ts"), "x\n");
  const r = await check(repo, {}, ["typecheck", "rules", "doors"]);
  assert.deepEqual(r.steps.map((s) => [s.step, s.ok]), [["typecheck", false], ["rules", true], ["doors", false]]);
  assert.match(failuresOf(r, "typecheck")[0].fix, /add commands\.typecheck/);
  assert.match(failuresOf(r, "doors")[0].fix, /groundwork install --part doors/);
});

test("a doors failure's fix sends the agent to the door the finding names, or to stop and report, never to sign", async () => {
  const cfg: Config = { doors: {} };
  const repo = gatedRepo(cfg);
  fs.cpSync(path.join(import.meta.dirname, "fixtures/doors"), repo, { recursive: true });
  const [f] = failuresOf(await check(repo, cfg, ["doors"]), "doors");
  assert.match(f.message, /ReviewScreen\.tsx:6 isn't signed/);
  assert.doesNotMatch(f.fix, /sign the new code/);
  assert.match(f.fix, /leave the code unsigned/);
});

test("the doors step measures from the change's base, so a file that starts signing in the change keeps its findings", async () => {
  const cfg: Config = { doors: {} };
  const repo = gatedRepo(cfg);
  fs.cpSync(path.join(import.meta.dirname, "fixtures/doors"), repo, { recursive: true });
  fs.rmSync(path.join(repo, "src/components/ReviewScreen.tsx"));
  fs.rmSync(path.join(repo, "src/components/Forged.tsx"));
  const page = "src/components/Toggle.tsx";
  fs.writeFileSync(path.join(repo, page), "export const Toggle = () => <input type=\"checkbox\" />;\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "doors");
  fs.writeFileSync(path.join(repo, page), 'import { signOutput } from "@/lib/doors";\nexport const Toggle = () => <input {...signOutput("Toggle")} type="checkbox" />;\n');
  const [f] = failuresOf(await check(repo, cfg, ["doors"]), "doors");
  assert.match(f.message, /Toggle\.tsx:2 isn't signed: this file became a door in this change/);
});

test("a change's tag skips each step gate.exempt names for it, and the report says which tag", async () => {
  const cfg: Config = { gate: { exempt: { refactor: ["rules"] } } };
  const repo = gatedRepo(cfg);
  fs.writeFileSync(path.join(repo, "new.test.ts"), "test.only('new', f)\n");
  const r = await runCheck(repo, cfg, { base: "main", baseRef: "main", steps: ["rules"], tags: ["refactor"] });
  assert.deepEqual(r.steps, [{ step: "rules", ok: true, ms: 0, skipped: "exempt: refactor" }]);
  assert.equal((await runCheck(repo, cfg, { base: "main", baseRef: "main", steps: ["rules"], tags: ["feature"] })).ok, false);
});

test("the CLI prints the versioned report with the head it judged, records each failure once, and exits 0, 1 or 2", () => {
  const cfg: Config = { gate: { steps: ["rules"] } };
  const repo = gatedRepo(cfg);
  const [node, cli] = groundwork();
  const run = (...args: string[]) => spawnSync(node, [cli, "check", ...args], { cwd: repo, encoding: "utf8" });
  assert.equal(run("--json").status, 0);
  fs.writeFileSync(path.join(repo, "new.test.ts"), "test.only('new', f)\n");
  const failed = run("--json", "--base", "main");
  assert.equal(failed.status, 1);
  const report = JSON.parse(failed.stdout) as CheckReport;
  assert.deepEqual([report.version, report.ok, report.base, report.steps.map((s) => s.step)], [1, false, "main", ["rules"]]);
  assert.deepEqual([report.head, report.baseSha, report.dirty], [git(repo, "rev-parse", "HEAD"), git(repo, "rev-parse", "main"), true]);
  run("--json", "--base", "main");
  assert.deepEqual(readLines(ledgerFile(repo, "gate")).map((o) => [o.rule, o.file, o.line]), [["no-focused-tests", "new.test.ts", 1]]);
  assert.equal(run("--steps", "rules,nope").status, 2);
});

test("the Stop hook blocks a writer while the gate fails, up to gate.hookBlocks, then lets the session stop and report", async () => {
  const cfg: Config = { gate: { base: "main", steps: ["rules"], hookBlocks: 2 } };
  const repo = gatedRepo(cfg);
  const input = { cwd: repo, session_id: "s1" };
  assert.deepEqual(await stopHook(input), {}, "no change, nothing to gate");

  fs.writeFileSync(path.join(repo, "new.test.ts"), "test.only('new', f)\n");
  for (const n of [1, 2]) {
    const reply = JSON.parse((await stopHook(input)).stdout ?? "{}");
    assert.equal(reply.decision, "block");
    assert.match(reply.reason, new RegExp(`block ${n} of 2[\\s\\S]*no-focused-tests[\\s\\S]*remove \\.only`));
  }
  const last = await stopHook(input);
  assert.equal(last.stdout, undefined);
  assert.match(last.stderr ?? "", /blocked this session 2 times; letting it stop without running the gate again/);

  fs.writeFileSync(path.join(repo, "new.test.ts"), "test('new', f)\n");
  assert.deepEqual(await stopHook(input), {});
  assert.deepEqual(await stopHook({ cwd: gatedRepo({}), session_id: "s2" }), {}, "a config without a gate section is never gated");
  const off = gatedRepo({ gate: { base: "main", steps: ["typecheck"], hookBlocks: 0 } });
  fs.writeFileSync(path.join(off, "new.test.ts"), "test.only('new', f)\n");
  assert.deepEqual(await stopHook({ cwd: off, session_id: "s4" }), {}, "hookBlocks 0 turns the hook off before any step runs");
  const cheap = gatedRepo({ gate: { base: "main", steps: ["typecheck"], hookSteps: ["rules"] } });
  fs.writeFileSync(path.join(cheap, "new.test.ts"), "test.only('new', f)\n");
  const reason = JSON.parse((await stopHook({ cwd: cheap, session_id: "s5" })).stdout ?? "{}").reason as string;
  assert.match(reason, /no-focused-tests/);
  assert.doesNotMatch(reason, /typecheck/, "the hook runs gate.hookSteps, not gate.steps");
  fs.writeFileSync(path.join(repo, "new.test.ts"), "test.only('again', f)\n");
  assert.deepEqual(await stopHook({ cwd: repo, session_id: "s3" }, "verify"), {}, "a role with no file-editing tools is never gated");
  assert.equal(JSON.parse((await stopHook({ cwd: repo, session_id: "s3" }, "dev")).stdout ?? "{}").decision, "block");
});

test("the e2e step runs nothing for a change that reaches no screen, and only the specs mapped to the screens it changes", async () => {
  const PRINT = [process.execPath, "-e", "console.log('ran ' + process.argv.slice(1).join(' ')); process.exit(1)"];
  const cfg: Config = { commands: { e2e: PRINT }, gate: { relatedTest: { routes: { "/history/**": ["e2e/history.spec.ts"], "/": ["e2e/home.spec.ts"] } } } };
  const repo = gatedRepo(cfg);
  fs.mkdirSync(path.join(repo, "app/history"), { recursive: true });
  fs.mkdirSync(path.join(repo, "e2e"));
  for (const f of ["e2e/history.spec.ts", "e2e/home.spec.ts"]) fs.writeFileSync(path.join(repo, f), "test('x', () => {});\n");
  fs.writeFileSync(path.join(repo, "app/history/page.tsx"), "export default function Page() { return null; }\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "screens");

  fs.writeFileSync(path.join(repo, "CLAUDE.md"), "Read the brief first.\n");
  assert.deepEqual((await check(repo, cfg, ["e2e"])).steps[0].skipped, "the change reaches no screen a spec covers");

  fs.writeFileSync(path.join(repo, "app/history/page.tsx"), "export default function Page() { return 'history'; }\n");
  const [f] = failuresOf(await check(repo, cfg, ["e2e"]), "e2e");
  assert.match(f.message, /ran e2e\/history\.spec\.ts$/);
});

test("a command rule whose script this checkout lacks is not in force here: the rules step names it and passes", async () => {
  const repo = gatedRepo({});
  fs.writeFileSync(
    path.join(rulesDir(repo), "copy.mjs"),
    `export const rules = [{ id: "ui-copy-short", why: "w", layer: "check", kind: "command", run: ["node", "scripts/lint-copy.mjs"], finding: /^(?<file>[^:]+):(?<line>\\d+)\\s+(?<message>.+)$/, fix: "shorten it", fixtures: { fails: [{ file: "a.tsx", text: "x" }], passes: [{ file: "a.tsx", text: "y" }] } }];\n`
  );
  fs.writeFileSync(path.join(repo, "page.tsx"), "export const p = 1;\n");
  const before = await check(repo, {}, ["rules"]);
  assert.equal(before.ok, true);
  assert.equal(before.steps[0].skipped, "not in force here: ui-copy-short runs scripts/lint-copy.mjs, which this checkout lacks");

  fs.mkdirSync(path.join(repo, "scripts"));
  fs.writeFileSync(path.join(repo, "scripts/lint-copy.mjs"), "console.log('page.tsx:1 copy: too long'); process.exit(1);\n");
  assert.deepEqual(failuresOf(await check(repo, {}, ["rules"]), "rules").map((f) => f.message), ["copy: too long"], "once the checkout holds it, the rule runs");
});

test("a step that may rebuild the build starts once typecheck is done; other steps run beside typecheck", async () => {
  const log = path.join(tmpDir(), "order.log");
  const step = (name: string, ms: number) => [process.execPath, "-e", `const fs=require("fs");fs.appendFileSync(${JSON.stringify(log)},"${name} start\\n");setTimeout(()=>fs.appendFileSync(${JSON.stringify(log)},"${name} end\\n"),${ms})`];
  const cfg: Config = { commands: { typecheck: step("typecheck", 400), build: step("build", 10), lint: step("lint", 10) } };
  const repo = gatedRepo(cfg);
  const r = await check(repo, cfg, ["typecheck", "build", "lint"]);
  assert.equal(r.ok, true);
  const order = fs.readFileSync(log, "utf8").trim().split("\n");
  assert.ok(order.indexOf("build start") > order.indexOf("typecheck end"), order.join(", "));
  assert.ok(order.indexOf("lint start") < order.indexOf("typecheck end"), order.join(", "));
});

test("the rule steps run while the repo's commands do, not before them", async () => {
  const log = path.join(tmpDir(), "order.log");
  const mark = (name: string, ms: number) => `const fs=require("fs");fs.appendFileSync(${JSON.stringify(log)},"${name} start\\n");setTimeout(()=>fs.appendFileSync(${JSON.stringify(log)},"${name} end\\n"),${ms})`;
  const cfg: Config = { commands: { lint: [process.execPath, "-e", mark("lint", 50)] } };
  const repo = gatedRepo(cfg);
  fs.writeFileSync(
    path.join(rulesDir(repo), "slow.mjs"),
    `export const rules = [{ id: "slow", why: "w", layer: "check", kind: "command", run: [${JSON.stringify(process.execPath)}, "-e", ${JSON.stringify(mark("rules", 600))}], finding: /^(?<file>[^:]+):(?<line>\\d+) (?<message>.+)$/, fix: "f", fixtures: { fails: [{ file: "a.ts", text: "x" }], passes: [{ file: "a.ts", text: "y" }] } }];\n`
  );
  fs.writeFileSync(path.join(repo, "a.ts"), "x\n");
  assert.equal((await check(repo, cfg, ["rules", "lint"])).ok, true);
  const order = fs.readFileSync(log, "utf8").trim().split("\n");
  assert.ok(order.indexOf("lint start") < order.indexOf("rules end"), order.join(", "));
});

test("a step that passed on the same tree, base, config and rules passes again without running; a change or a failure runs it", async () => {
  const log = path.join(tmpDir(), "runs.log");
  const cfg: Config = { commands: { lint: [process.execPath, "-e", `require("fs").appendFileSync(${JSON.stringify(log)},"lint\\n");process.exit(require("fs").existsSync("bad.txt")?1:0)`] } };
  const repo = gatedRepo(cfg);
  fs.writeFileSync(path.join(repo, "a.ts"), "x\n");
  const runs = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").length : 0);

  assert.equal((await check(repo, cfg, ["rules", "lint"])).steps[1].cached, undefined);
  const again = await check(repo, cfg, ["rules", "lint"]);
  assert.deepEqual([again.ok, again.steps.map((s) => s.cached), runs()], [true, [true, true], 1]);
  assert.match(describeCheck(again), /ok {3}lint cached/);

  fs.writeFileSync(path.join(repo, "a.ts"), "y\n");
  await check(repo, cfg, ["rules", "lint"]);
  assert.equal(runs(), 2, "an edit is a new tree, so the step runs");

  fs.writeFileSync(path.join(repo, "bad.txt"), "x\n");
  await check(repo, cfg, ["lint"]);
  await check(repo, cfg, ["lint"]);
  assert.equal(runs(), 4, "a failure is never kept, so it runs every time");

  fs.rmSync(path.join(repo, "bad.txt"));
  await runCheck(repo, cfg, { base: "main", baseRef: "main", steps: ["lint"], output: "stderr", reuse: false });
  assert.equal(runs(), 5, "reuse false runs it although it passed here before");
});

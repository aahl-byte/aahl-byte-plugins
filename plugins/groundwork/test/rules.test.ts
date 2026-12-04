import { execFileSync, spawnSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prove } from "../lib/rules/prove.ts";
import { lowerBaselines, ratchetStatus, startBaseline } from "../lib/rules/ratchet.ts";
import { loadRules, ruleById, rulesDir } from "../lib/rules/registry.ts";
import { projectDir } from "../lib/store.ts";
import { enforcedPaths, refusal } from "../lib/rules/guard.ts";
import { holdRules } from "../lib/rules/pending.ts";
import type { Config } from "../lib/types.ts";
import { PLUGIN, linkProject, tmpDir } from "./helpers.ts";

const LINT_TESTIDS = path.join(PLUGIN, "test/fixtures/lint-testids.mjs");

function gitRepo(): string {
  const repo = tmpDir();
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  fs.writeFileSync(path.join(repo, ".gitignore"), ".TODO\n");
  commit(repo, "init");
  linkProject(repo, {});
  return repo;
}

/** Writes a category file into the project store's rules. */
function writeRules(repo: string, file: string, text: string): void {
  fs.mkdirSync(rulesDir(repo), { recursive: true });
  fs.writeFileSync(path.join(rulesDir(repo), file), text);
}

function commit(repo: string, message: string): void {
  execFileSync("git", ["add", "-A"], { cwd: repo });
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", message], { cwd: repo });
}

function write(repo: string, rel: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
  fs.writeFileSync(path.join(repo, rel), text);
}

/** A category file holding `body` as its rules list. */
const category = (body: string) => `export const rules = ${body};\n`;

const NO_ONLY = `{
  id: "no-focused-tests",
  why: "A focused test skips the rest of the suite.",
  layer: "check",
  kind: "added-lines",
  files: ["**/*.test.ts"],
  match: /\\b(it|test|describe)\\.only\\s*\\(/g,
  fix: "remove .only",
  fixtures: { fails: [{ file: "a.test.ts", text: "test.only('x', () => {})" }], passes: [{ file: "a.test.ts", text: "test('x', () => {})" }] },
}`;

const TESTIDS = `{
  id: "interactive-testids",
  why: "E2E specs select by data-testid.",
  layer: "test",
  kind: "command",
  run: ["node", ${JSON.stringify(LINT_TESTIDS)}],
  files: ["**/*.tsx"],
  finding: /^(?<file>[^:]+):(?<line>\\d+)\\s+(?<message>.+)$/,
  fix: "add a data-testid",
  fixtures: {
    fails: [{ file: "components/Save.tsx", text: "<button onClick={save}>Save</button>" }],
    passes: [{ file: "components/Save.tsx", text: "<button data-testid=\\"save\\" onClick={save}>Save</button>" }],
  },
}`;

test("every example rule of the three file kinds is proven against its fixtures", async () => {
  const repo = gitRepo();
  for (const f of ["comments.mjs", "files.mjs"]) fs.cpSync(path.join(PLUGIN, "examples/rules", f), path.join(rulesDir(repo), f));
  const registry = await loadRules(repo);
  assert.deepEqual(registry.problems, []);
  assert.deepEqual(registry.rules.map((r) => [r.category, r.id]), [["comments", "no-ticket-ids-in-comments"], ["files", "tsconfig-untouched"], ["files", "no-env-files"]]);
  for (const rule of registry.rules) assert.equal((await prove(rule, repo)).ok, true, rule.id);
});

test("a command rule is proven by running its command on each fixture written as a file", async () => {
  const repo = gitRepo();
  writeRules(repo, "testing.mjs", category(`[${TESTIDS}]`));
  const proof = await prove(ruleById(await loadRules(repo), "interactive-testids"), repo);
  assert.equal(proof.ok, true);
  assert.equal(proof.fails[0].message, "button without a data-testid");
});

test("a sample of several files proves a command rule that relates the files of one change", async () => {
  const repo = gitRepo();
  writeRules(repo, "testing.mjs", category(`[{
    id: "no-mock-of-changed-module",
    why: "A test that mocks the module its change edits never runs the edit.",
    layer: "test",
    kind: "command",
    run: ["node", ${JSON.stringify(path.join(PLUGIN, "test/fixtures/mock-of-changed.mjs"))}],
    finding: /^(?<file>[^:]+):(?<line>\\d+)\\s+(?<message>.+)$/,
    fix: "test the edited module for real; mock only what the change leaves alone",
    fixtures: {
      fails: [{ files: [{ file: "lib/price.ts", text: "export const price = 2;" }, { file: "lib/price.test.ts", text: "jest.mock('./price');" }] }],
      passes: [{ files: [{ file: "lib/price.ts", text: "export const price = 2;" }, { file: "lib/price.test.ts", text: "jest.mock('./tax');" }] }],
    },
  }]`));
  const proof = await prove((await loadRules(repo)).rules[0], repo);
  assert.equal(proof.ok, true, JSON.stringify(proof));
  assert.equal(proof.fails[0].message, "mocks ./price, which this change edits");
});

test("rules prove finds a rule held in rules-pending by id, names each --dir when several branches hold it, names a script the checkout lacks, and reads a branch folder as --dir", () => {
  const repo = gitRepo();
  writeRules(repo, "checks.mjs", category(`[${NO_ONLY}]`));
  const hold = (branch: string) => {
    const staged = tmpDir();
    fs.writeFileSync(path.join(staged, "e2e.mjs"), category(`[${TESTIDS}]`));
    holdRules(repo, { branch, pr: `https://example/pr/${branch}`, cls: "c", files: ["e2e.mjs"], stagedDir: staged, fromDir: tmpDir() });
  };
  const rules = (...args: string[]) => spawnSync(process.execPath, [path.join(PLUGIN, "bin/groundwork.mjs"), "rules", ...args], { cwd: repo, encoding: "utf8" });

  hold("tune-a");
  const one = rules("prove", "interactive-testids");
  assert.equal(one.status, 0, one.stderr);
  assert.match(one.stdout, /interactive-testids: proven/);
  assert.match(one.stderr, /not in the store; proving the copy held for https:\/\/example\/pr\/tune-a/);
  assert.equal(rules("prove", "no-focused-tests").status, 0);

  const folder = rules("prove", "interactive-testids", "--dir", path.join(projectDir(repo), "rules-pending", "tune-a"));
  assert.equal(folder.status, 0, folder.stderr);

  const lacking = tmpDir();
  fs.writeFileSync(path.join(lacking, "sql.mjs"), category(`[${TESTIDS.replace('id: "interactive-testids"', 'id: "lint-sql"').replace(JSON.stringify(LINT_TESTIDS), '"scripts/lint-sql.mjs"')}]`));
  holdRules(repo, { branch: "tune-sql", pr: "https://example/pr/tune-sql", cls: "c", files: ["sql.mjs"], stagedDir: lacking, fromDir: tmpDir() });
  const elsewhere = rules("prove", "lint-sql");
  assert.equal(elsewhere.status, 1);
  assert.match(elsewhere.stderr, /lint-sql runs scripts\/lint-sql.mjs, which this checkout lacks; prove it in a checkout that holds it/);

  hold("tune-b");
  const two = rules("prove", "interactive-testids");
  assert.equal(two.status, 1);
  assert.match(two.stderr, /2 branches hold one; prove a branch's copy with --dir \S+tune-a\/rules or --dir \S+tune-b\/rules/);
});

test("a proof names the sample that came out wrong", async () => {
  const repo = gitRepo();
  const wrong = NO_ONLY.replace(`passes: [{ file: "a.test.ts", text: "test('x', () => {})" }]`, `passes: [{ file: "a.test.ts", text: "it.only('y', f)" }]`);
  writeRules(repo, "testing.mjs", category(`[${wrong}]`));
  const proof = await prove((await loadRules(repo)).rules[0], repo);
  assert.equal(proof.ok, false);
  assert.deepEqual(proof.passes.map((p) => p.result), ["failed"]);
});

test("an entry missing a field, of an unknown kind, or reusing an id is a problem and does not load", async () => {
  const repo = gitRepo();
  writeRules(repo, "a.mjs", category(`[${NO_ONLY}, { id: "half", kind: "added-lines" }, { ...${NO_ONLY}, kind: "regex" }]`));
  writeRules(repo, "b.mjs", category(`[${NO_ONLY}]`));
  writeRules(repo, "c.mjs", "export const nothing = 1;\n");
  const registry = await loadRules(repo);
  assert.deepEqual(registry.rules.map((r) => r.id), ["no-focused-tests"]);
  assert.equal(registry.problems.length, 4);
  assert.match(registry.problems.join("\n"), /a\.mjs entry 2 \(half\): needs why; needs layer; needs fix; needs fixtures/);
  assert.match(registry.problems.join("\n"), /kind must be added-lines, unchanged, paths or command/);
  assert.match(registry.problems.join("\n"), /b\.mjs entry 1: id no-focused-tests is already used/);
  assert.match(registry.problems.join("\n"), /c\.mjs: exports no `rules` list/);
});

test("a command rule's findings are fingerprinted by the code on their line, not by their shared message", async () => {
  const repo = gitRepo();
  writeRules(repo, "testing.mjs", category(`[${TESTIDS}]`));
  write(repo, "components/A.tsx", "<button onClick={save}>Save</button>\n<button onClick={close}>Close</button>\n");
  write(repo, "components/B.tsx", "<button onClick={save}>Save</button>\n");
  const started = await startBaseline(repo, {}, await loadRules(repo), "interactive-testids");
  assert.equal(started.baseline, 3);
  const counts = Object.values(JSON.parse(fs.readFileSync(path.join(projectDir(repo), "baselines/testing.json"), "utf8")).rules["interactive-testids"]) as { count: number }[];
  assert.deepEqual(counts.map((c) => c.count).sort(), [1, 2], "two distinct buttons, the Save one twice");
});

test("the ratchet counts by fingerprint, so moved code keeps its count, a new violation is over, and --update only lowers", async () => {
  const repo = gitRepo();
  const cfg: Config = {};
  writeRules(repo, "testing.mjs", category(`[${NO_ONLY}]`));
  write(repo, "a.test.ts", "test.only('one', f)\ntest.only('two', f)\n");
  const registry = await loadRules(repo);
  assert.equal((await startBaseline(repo, cfg, registry, "no-focused-tests")).baseline, 2);
  await assert.rejects(startBaseline(repo, cfg, registry, "no-focused-tests"), /already has a baseline/);

  fs.renameSync(path.join(repo, "a.test.ts"), path.join(repo, "b.test.ts"));
  assert.equal((await ratchetStatus(repo, cfg, registry)).ok, true);

  write(repo, "c.test.ts", "  test.only('three',   f)\n");
  const over = await ratchetStatus(repo, cfg, registry);
  assert.equal(over.ok, false);
  assert.deepEqual(over.rules[0].over.map((o) => [o.count, o.baseline, o.seen]), [[1, 0, ["c.test.ts:1"]]]);

  fs.rmSync(path.join(repo, "c.test.ts"));
  write(repo, "b.test.ts", "test.only('one', f)\n");
  assert.equal((await lowerBaselines(repo, cfg, registry)).rules[0].baseline, 1);
  write(repo, "b.test.ts", "test.only('one', f)\ntest.only('two', f)\n");
  const after = await lowerBaselines(repo, cfg, registry);
  assert.deepEqual([after.ok, after.rules[0].baseline], [false, 1]);
});

test("the guard refuses a role session's edits in the project store, and with a guard section the protected paths, except for a role the entry names", () => {
  const repo = gitRepo();
  const store = projectDir(repo);
  const cfg: Config = { guard: { protect: ["scripts/check.mjs", { path: "e2e/fixtures/", editableBy: ["tune-build"] }] } };
  const edit = (file: string, role?: string) => refusal({ tool_name: "Edit", tool_input: { file_path: file }, cwd: repo }, repo, cfg, role);
  assert.match(edit(path.join(store, "config.jsonc"), "dev") ?? "", /project store/);
  assert.match(edit(path.join(store, "baselines/testing.json"), "tune-build") ?? "", /project store/);
  assert.equal(edit(path.join(store, "config.jsonc")), null, "a session with no role is a person's, and may edit the store");
  assert.match(edit("scripts/check.mjs", "tune-build") ?? "", /enforcement file/);
  assert.equal(edit("e2e/fixtures/user.ts", "tune-build"), null);
  assert.match(edit("e2e/fixtures/user.ts") ?? "", /unless they run as tune-build/);
  assert.equal(edit("src/app.ts"), null);
  assert.match(refusal({ tool_name: "Edit", tool_input: { file_path: path.join(store, "config.jsonc") }, cwd: repo }, repo, {}, "dev") ?? "", /project store/, "the store is protected without a guard section");
  assert.equal(refusal({ tool_name: "Edit", tool_input: { file_path: "scripts/check.mjs" }, cwd: repo }, repo, {}, undefined), null);
});

test("with a guard section, the doors, test configs, hooks and every command rule's script are enforcement files", async () => {
  const repo = gitRepo();
  fs.mkdirSync(path.join(repo, "scripts"));
  fs.writeFileSync(path.join(repo, "scripts/lint-testids.mjs"), "");
  writeRules(repo, "testing.mjs", category(`[${TESTIDS.replace(JSON.stringify(LINT_TESTIDS), '"scripts/lint-testids.mjs"')}]`));
  const enforced = enforcedPaths(repo, await loadRules(repo));
  const cfg: Config = { guard: { protect: [{ path: "jest.config.ts", editableBy: ["tune-build"] }] } };
  const edit = (file: string, c: Config = cfg, role?: string) => refusal({ tool_name: "Write", tool_input: { file_path: file }, cwd: repo }, repo, c, role, enforced);
  for (const file of ["scripts/lint-testids.mjs", "doors/flags.json", "e2e/playwright.config.ts", ".claude/settings.json", ".groundwork/timing/vitest.mjs"]) {
    assert.match(edit(file) ?? "", /is an enforcement file/, file);
  }
  assert.equal(edit("jest.config.ts", cfg, "tune-build"), null, "a protect entry's editableBy opens an enforcement file to its role");
  assert.equal(edit("scripts/other.mjs"), null);
  assert.equal(edit("doors/flags.json", {}), null, "without a guard section only the store is protected");
});

test("the Bash guard refuses what the parts that are on replace, and lets the rest run", () => {
  const cfg: Config = { worktrees: { sharedDeps: true } };
  const bash = (command: string, cwd = "/repo") => refusal({ tool_name: "Bash", tool_input: { command }, cwd }, "/repo", cfg, undefined);
  assert.match(bash("git worktree add ../x") ?? "", /groundwork wt new/);
  assert.match(bash("cd x && pkill node") ?? "", /kill <pid>/);
  assert.match(bash("git stash") ?? "", /stash is shared/);
  assert.match(bash("npm install lodash", "/repo/.claude/worktrees/a") ?? "", /shared deps cache/);
  for (const fine of ["npm install lodash", "echo pkill", "git stash push -u -m wip-1", "git status"]) assert.equal(bash(fine), null, fine);
  assert.equal(refusal({ tool_name: "Bash", tool_input: { command: "git worktree add x" } }, "/repo", {}, undefined), null);
  const quiet: Config = { worktrees: { sharedDeps: true, sessionHooks: false } };
  assert.equal(refusal({ tool_name: "Bash", tool_input: { command: "git worktree add x" }, cwd: "/repo" }, "/repo", quiet, undefined), null, "sessionHooks false turns the refusals off");
});

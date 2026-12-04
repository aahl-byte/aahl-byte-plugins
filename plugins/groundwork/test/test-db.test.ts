import { execFileSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { runCheck, type CheckReport } from "../lib/gate/check.ts";
import type { Config, GateStep } from "../lib/types.ts";
import { linkProject, tmpDir } from "./helpers.ts";

const git = (repo: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" }).trim();

/**
 * Stands in for a database test runner: each file passes when the run carries the clone's URL and the SQL beside it
 * says "fixed", printing Jest's PASS and FAIL lines; it logs the files and the URL it was given.
 */
const RUNNER = `
const fs = require("node:fs"), path = require("node:path");
const files = process.argv.slice(2);
fs.appendFileSync(process.env.DB_RUN_LOG, JSON.stringify({ files, url: process.env.GROUNDWORK_DB_URL, app: process.env.APP_DB }) + "\\n");
let failed = false;
for (const f of files) {
  const sql = fs.readFileSync(path.join(path.dirname(f).replace(/\\/__tests__$/, ""), "orders.sql"), "utf8");
  const ok = process.env.GROUNDWORK_DB_URL === "postgres://clone-9" && sql.includes("fixed");
  console.log((ok ? "PASS " : "FAIL ") + f);
  if (!ok) { console.log("  ● orders > returns the open orders"); failed = true; }
}
process.exit(failed ? 1 : 0);
`;

/** A repo whose main branch holds SQL, the code loading it by path, a unit test and a database test of that code. */
function dbRepo(extra: Partial<NonNullable<Config["gate"]>> = {}): { repo: string; cfg: Config; runs: () => { files: string[]; url: string; app: string }[]; released: () => string } {
  const repo = tmpDir();
  const dir = tmpDir();
  const runLog = path.join(dir, "runs.jsonl");
  const releaseLog = path.join(dir, "released");
  fs.writeFileSync(path.join(dir, "runner.cjs"), RUNNER);
  const files: Record<string, string> = {
    ".gitignore": ".TODO\n",
    "lib/orders.sql": "select * from orders -- broken\n",
    "lib/orders.ts": 'import fs from "node:fs";\nexport const ordersSql = () => fs.readFileSync("lib/orders.sql", "utf8");\n',
    "lib/orders.test.ts": 'import { ordersSql } from "./orders";\ntest("x", () => ordersSql());\n',
    "lib/orders.db.test.ts": 'import { ordersSql } from "./orders";\ntest("returns the open orders", () => ordersSql());\n',
    "lib/other.ts": "export const x = 1;\n",
  };
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
    fs.writeFileSync(path.join(repo, f), text);
  }
  git(repo, "init", "-q", "-b", "main");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  const cfg: Config = {
    tests: {
      db: {
        acquire: [process.execPath, "-e", `console.log(JSON.stringify({identity:"pool-9",url:"postgres://clone-9"}))`],
        release: ["sh", "-c", `echo "$0" >> ${releaseLog}`, "{identity}"],
        env: { APP_DB: "{url}" },
      },
    },
    gate: { testDb: { command: ["env", `DB_RUN_LOG=${runLog}`, process.execPath, path.join(dir, "runner.cjs")] }, ...extra },
  };
  linkProject(repo, cfg);
  const runs = () => (fs.existsSync(runLog) ? fs.readFileSync(runLog, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
  const released = () => (fs.existsSync(releaseLog) ? fs.readFileSync(releaseLog, "utf8") : "");
  return { repo, cfg, runs, released };
}

const check = (repo: string, cfg: Config, step: GateStep = "testDb") => runCheck(repo, cfg, { base: "main", baseRef: "main", steps: [step], reuse: false });
const failures = (r: CheckReport) => r.steps[0].failures ?? [];

test("testDb runs the database tests a changed .sql reaches through the code loading it, against a leased clone, then releases it", async () => {
  const { repo, cfg, runs, released } = dbRepo();
  fs.writeFileSync(path.join(repo, "lib/orders.sql"), "select * from orders where open -- fixed\n");
  const r = await check(repo, cfg);
  assert.deepEqual([r.ok, failures(r)], [true, []]);
  assert.deepEqual(runs(), [{ files: ["lib/orders.db.test.ts"], url: "postgres://clone-9", app: "postgres://clone-9" }]);
  assert.equal(released(), "pool-9\n");
});

test("a failing database test fails testDb with the runner's output, and the clone is still released", async () => {
  const { repo, cfg, released } = dbRepo();
  fs.appendFileSync(path.join(repo, "lib/orders.sql"), "-- still broken\n");
  const [f] = failures(await check(repo, cfg));
  assert.equal(f.rule, "testDb");
  assert.match(f.message, /^1 database test file the change reaches \(lib\/orders\.db\.test\.ts\) exited 1 against a leased clone:\n[\s\S]*FAIL lib\/orders\.db\.test\.ts/);
  assert.equal(f.fix, "fix what the database tests report above");
  assert.equal(released(), "pool-9\n");
});

test("a database test beside a changed .sql runs even when no code names the file", async () => {
  const { repo, cfg, runs } = dbRepo();
  fs.mkdirSync(path.join(repo, "lib/__tests__"));
  fs.writeFileSync(path.join(repo, "lib/__tests__/report.db.test.ts"), 'test("report", () => {});\n');
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "report test");
  fs.writeFileSync(path.join(repo, "lib/report.sql"), "select 1\n");
  fs.writeFileSync(path.join(repo, "lib/orders.sql"), "select 1 -- fixed\n");
  await check(repo, cfg);
  assert.deepEqual(runs().map((r) => r.files), [["lib/__tests__/report.db.test.ts", "lib/orders.db.test.ts"]]);
});

test("testDb skips a change that reaches no database test, and fails when it cannot lease or run one", async () => {
  const { repo, cfg, runs } = dbRepo();
  fs.appendFileSync(path.join(repo, "lib/other.ts"), "export const y = 2;\n");
  assert.equal((await check(repo, cfg)).steps[0].skipped, "no database test the change reaches");
  assert.deepEqual(runs(), []);
  const noPool: Config = { ...cfg, tests: {} };
  linkProject(repo, noPool);
  assert.match(failures(await check(repo, noPool))[0].message, /tests\.db is not set/);
});

test("redGreen runs a changed database test through the lease: red on the base's SQL, green on the change's", async () => {
  const { repo, cfg, runs } = dbRepo();
  fs.writeFileSync(path.join(repo, "lib/orders.sql"), "select * from orders where open -- fixed\n");
  fs.appendFileSync(path.join(repo, "lib/orders.db.test.ts"), 'test("only open ones", () => ordersSql());\n');
  const r = await check(repo, cfg, "redGreen");
  assert.deepEqual(failures(r), []);
  assert.deepEqual(runs().map((x) => [x.files, x.url]), [[["lib/orders.db.test.ts"], "postgres://clone-9"], [["lib/orders.db.test.ts"], "postgres://clone-9"]]);
});

test("redGreen fails a database test that passes without the change", async () => {
  const { repo, cfg } = dbRepo();
  fs.writeFileSync(path.join(repo, "lib/orders.sql"), "select 1 -- fixed\n");
  git(repo, "commit", "-qam", "fixed already");
  fs.appendFileSync(path.join(repo, "lib/orders.db.test.ts"), 'test("more", () => ordersSql());\n');
  const [f] = failures(await check(repo, cfg, "redGreen"));
  assert.match(f.message, /^passes without the change/);
});

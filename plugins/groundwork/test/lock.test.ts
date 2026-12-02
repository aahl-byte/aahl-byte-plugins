import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { lockStates, underLock } from "../lib/lock.ts";
import { groundwork } from "../lib/rh.ts";
import "./helpers.ts";

const [node, cli] = groundwork();
const lock = (...args: string[]) => spawnSync(node, [cli, "lock", ...args], { encoding: "utf8" });
const marks = () => path.join(process.env.GROUNDWORK_DATA!, `marks-${process.hrtime.bigint()}.log`);
/** A command that logs `<label> start`, waits `ms`, and logs `<label> end`. */
const mark = (log: string, label: string, ms: number) => [node, "-e", `const fs = require("fs"); fs.appendFileSync(${JSON.stringify(log)}, "${label} start\\n"); setTimeout(() => fs.appendFileSync(${JSON.stringify(log)}, "${label} end\\n"), ${ms});`];
/** A command that logs `<label> start`, holds until `release` exists, and logs `<label> end`. */
const holdUntil = (log: string, label: string, release: string) => [node, "-e", `const fs = require("fs"); fs.appendFileSync(${JSON.stringify(log)}, "${label} start\\n"); const t = setInterval(() => { if (fs.existsSync(${JSON.stringify(release)})) { clearInterval(t); fs.appendFileSync(${JSON.stringify(log)}, "${label} end\\n"); } }, 10);`];
const started = (log: string, label: string) => fs.existsSync(log) && fs.readFileSync(log, "utf8").includes(`${label} start`);
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 20));
};
/** Spawns a process with a promise of its exit made at once, so a quick exit is never missed. */
const start = (args: string[], opts: Parameters<typeof spawn>[2] = { stdio: "ignore" }): ChildProcess & { done: Promise<unknown> } => {
  const p = spawn(node, args, opts) as ChildProcess & { done: Promise<unknown> };
  p.done = new Promise((r) => p.on("exit", r));
  return p;
};
const lines = (log: string) => fs.readFileSync(log, "utf8").trim().split("\n");

test("a command run under a lock gets its exit code back, sees the lock held, and a nested take of the same lock passes straight through", () => {
  const r = lock("heavy", "--", ...groundwork("lock", "heavy", "--shared", "--", process.execPath, "-e", "console.log(process.env.GROUNDWORK_LOCKS); process.exit(4)"));
  assert.deepEqual([r.status, r.stdout.trim()], [4, "heavy"]);
  assert.deepEqual(lockStates().map((s) => [s.name, s.holders]), [["heavy", []]], "the holder record is gone once the command ends");
  const upgrade = lock("heavy", "--shared", "--", ...groundwork("lock", "heavy", "--", "true"));
  assert.match(upgrade.stderr, /a shared holder can't take it exclusively/);
  assert.equal(lock("Heavy!", "--", "true").status, 2);
  assert.equal(lock("heavy").status, 2, "no command");
});

test("shared holders run together, and an exclusive taker waits for them, says who holds it, and keeps later shared takers out", async () => {
  const log = marks();
  const release = `${log}.release`;
  // a holds until the snapshot below is taken, however slow a loaded machine is to queue the others.
  const a = start([cli, "lock", "heavy", "--shared", "--", ...holdUntil(log, "a", release)]);
  await until(() => started(log, "a"));
  const b = start([cli, "lock", "heavy", "--shared", "--", ...mark(log, "b", 300)]);
  await until(() => started(log, "b"));
  let stderr = "";
  const x = start([cli, "lock", "heavy", "--wait-msg", "rosm e2e is queued", "--", ...mark(log, "x", 300)], {});
  x.stderr!.on("data", (d) => (stderr += d));
  await until(() => stderr.includes("waiting"));
  const c = start([cli, "lock", "heavy", "--shared", "--", ...mark(log, "c", 10)]);
  await until(() => lockStates()[0]?.waiters.length === 2);
  const busy = lockStates()[0];
  assert.ok(busy.holders.length >= 1 && busy.holders.every((h) => h.mode === "shared"), "only shared holders hold it while the exclusive taker waits");
  assert.deepEqual(busy.waiters.map((w) => w.mode).sort(), ["exclusive", "shared"]);
  assert.match(lock("status").stdout, /^heavy: held by pid \d+ \((shared|exclusive)\) in /);
  fs.writeFileSync(release, "");

  await Promise.all([a, b, x, c].map((p) => p.done));
  assert.match(stderr, /groundwork lock heavy: waiting to take it exclusive; held by pid \d+ \(shared\) in .*\nrosm e2e is queued/);
  const order = lines(log);
  assert.ok(order.indexOf("b start") < order.indexOf("a end"), "two shared holders overlap");
  assert.ok(order.indexOf("x start") > order.indexOf("a end"), "the exclusive taker waits for every shared holder");
  assert.ok(order.indexOf("c start") > order.indexOf("x end"), "a shared taker that came after a waiting exclusive one goes after it");
});

test("heavy work is wrapped in the lock, shared or exclusive, unless the process already holds enough of it", () => {
  assert.deepEqual(underLock("heavy", ["npm", "run", "e2e"], {}, {}), groundwork("lock", "heavy", "--", "npm", "run", "e2e"));
  assert.deepEqual(underLock("heavy", ["tsc"], { shared: true }, {}), groundwork("lock", "heavy", "--shared", "--", "tsc"));
  assert.deepEqual(underLock("heavy", ["npm", "run", "e2e"], {}, { GROUNDWORK_LOCKS: "heavy" }), ["npm", "run", "e2e"]);
  assert.deepEqual(underLock("heavy", ["tsc"], { shared: true }, { GROUNDWORK_LOCKS: "heavy:shared" }), ["tsc"]);
});

test("a polite exclusive taker waits for a gap and lets shared takers that come after it go first", async () => {
  const log = marks();
  const release = `${log}.release`;
  const a = start([cli, "lock", "heavy", "--shared", "--", ...holdUntil(log, "a", release)]);
  await until(() => started(log, "a"));
  const x = start([cli, "lock", "heavy", "--polite", "--", ...mark(log, "x", 10)]);
  await until(() => lockStates()[0]?.waiters.length === 1);
  const c = start([cli, "lock", "heavy", "--shared", "--", ...mark(log, "c", 10)]);
  await until(() => started(log, "c"));
  assert.ok(started(log, "c") && !started(log, "x"), "a shared taker after the polite one runs beside the shared holder");
  fs.writeFileSync(release, "");
  await Promise.all([a, x, c].map((p) => p.done));
  const order = lines(log);
  assert.ok(order.indexOf("x start") > order.indexOf("a end") && order.indexOf("x start") > order.indexOf("c end"), order.join(", "));
});

test("under GROUNDWORK_POLITE, set by a background harness, a plain exclusive take waits for a gap like --polite", async () => {
  const log = marks();
  const release = `${log}.release`;
  const a = start([cli, "lock", "heavy", "--shared", "--", ...holdUntil(log, "a", release)]);
  await until(() => started(log, "a"));
  const x = start([cli, "lock", "heavy", "--", ...mark(log, "x", 10)], { stdio: "ignore", env: { ...process.env, GROUNDWORK_POLITE: "1" } });
  await until(() => lockStates()[0]?.waiters.length === 1);
  const c = start([cli, "lock", "heavy", "--shared", "--", ...mark(log, "c", 10)]);
  await until(() => started(log, "c"));
  assert.ok(started(log, "c") && !started(log, "x"), "a shared taker after it runs beside the shared holder");
  fs.writeFileSync(release, "");
  await Promise.all([a, x, c].map((p) => p.done));
});

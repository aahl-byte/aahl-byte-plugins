import { spawn, spawnSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { lockStates, underLock } from "../lib/lock.ts";
import { groundwork } from "../lib/rh.ts";
import "./helpers.ts";

const lock = (...args: string[]) => spawnSync(groundwork()[0], [...groundwork().slice(1), "lock", ...args], { encoding: "utf8" });

test("a command run under a lock gets its exit code back, sees the lock held, and a nested lock of the same name passes straight through", () => {
  const r = lock("heavy", "--", ...groundwork("lock", "heavy", "--", process.execPath, "-e", "console.log(process.env.GROUNDWORK_LOCKS); process.exit(4)"));
  assert.deepEqual([r.status, r.stdout.trim()], [4, "heavy"]);
  assert.deepEqual(lockStates().map((s) => [s.name, s.holder]), [["heavy", null]], "the holder record is gone once the command ends");
  assert.equal(lock("Heavy!", "--", "true").status, 2);
  assert.equal(lock("heavy").status, 2, "no command");
});

test("a second run waits for the holder, says who holds it, and status lists the holder and the waiter", async () => {
  const marks = path.join(process.env.GROUNDWORK_DATA!, "marks.log");
  const mark = (label: string, ms: number) => [process.execPath, "-e", `const fs = require("fs"); fs.appendFileSync(${JSON.stringify(marks)}, "${label} start\\n"); setTimeout(() => fs.appendFileSync(${JSON.stringify(marks)}, "${label} end\\n"), ${ms});`];
  const [node, cli] = groundwork();
  const first = spawn(node, [cli, "lock", "heavy", "--", ...mark("first", 1500)], { stdio: "ignore" });
  const holderFile = path.join(process.env.GROUNDWORK_DATA!, "locks/heavy.holder.json");
  for (let i = 0; i < 100 && !fs.existsSync(holderFile); i++) await new Promise((r) => setTimeout(r, 20));

  let stderr = "";
  const second = spawn(node, [cli, "lock", "heavy", "--wait-msg", "rosm e2e is queued", "--", ...mark("second", 10)]);
  second.stderr.on("data", (d) => (stderr += d));
  for (let i = 0; i < 100 && !stderr.includes("waiting"); i++) await new Promise((r) => setTimeout(r, 20));
  const busy = lockStates()[0];
  assert.match(busy.holder?.command.join(" ") ?? "", /first start/);
  assert.equal(busy.waiters.length, 1);
  assert.equal(busy.waiters[0].pid, second.pid);
  assert.match(lock("status").stdout, /^heavy: held by pid \d+ in .*, since .* \(\d+ min\)\n {2}waiting: pid/);

  await Promise.all([first, second].map((p) => new Promise((r) => p.on("exit", r))));
  assert.match(stderr, /groundwork lock heavy: waiting; held by pid \d+ in .* running `.*first start.*`, since .*\nrosm e2e is queued/);
  assert.deepEqual(fs.readFileSync(marks, "utf8").trim().split("\n"), ["first start", "first end", "second start", "second end"]);
  assert.deepEqual(lockStates()[0].waiters, []);
});

test("heavy work is wrapped in the lock unless the process already holds it", () => {
  assert.deepEqual(underLock("heavy", ["npm", "run", "e2e"], {}), groundwork("lock", "heavy", "--", "npm", "run", "e2e"));
  assert.deepEqual(underLock("heavy", ["npm", "run", "e2e"], { GROUNDWORK_LOCKS: "heavy" }), ["npm", "run", "e2e"]);
});

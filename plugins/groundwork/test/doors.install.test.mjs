import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseJsonc } from "../lib/config.ts";
import { DOORS_DIR, TEMPLATES_DIR } from "./doors.helpers.mjs";

function repo(pkg = { devDependencies: { vitest: "^4", "@playwright/test": "1.60.0" } }, files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "groundwork-install-"));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(pkg));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

const install = (dir, ...args) => spawnSync(process.execPath, [path.join(DOORS_DIR, "install.mjs"), "--repo", dir, ...args], { encoding: "utf8" });
const read = (dir, f) => fs.readFileSync(path.join(dir, f), "utf8");
const doorsConfig = (dir) => parseJsonc(read(dir, "doors/config.json"));

test("scaffolds the helper, its test, the e2e recorder, an empty flag file and the doors config", () => {
  const dir = repo();
  const r = install(dir, "--door-folder", "src/components/ui");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(read(dir, "src/lib/doors.ts"), read(TEMPLATES_DIR, "doors.ts"));
  assert.equal(read(dir, "src/lib/doors.test.ts"), read(TEMPLATES_DIR, "doors.test.ts"));
  assert.equal(read(dir, "e2e/doorRequests.ts"), read(TEMPLATES_DIR, "doorRequests.ts"));
  assert.deepEqual(JSON.parse(read(dir, "doors/flags.json")), { flags: [] });
  const config = doorsConfig(dir);
  assert.equal(config.helper, "src/lib/doors.ts");
  assert.deepEqual(config.doorFolders, [{ path: "src/components/ui", why: "" }]);
  assert.equal(config.requestLog, "test-results/door-requests");
  assert.match(r.stdout, /next:/);
});

test("writes the cleanup configs only with --cleanup", () => {
  const off = repo();
  assert.equal(install(off).status, 0);
  assert.ok(!fs.existsSync(path.join(off, "cleanup")));

  const on = repo();
  assert.equal(install(on, "--cleanup").status, 0);
  assert.deepEqual(JSON.parse(read(on, "cleanup/seeds.json")), { seeds: [] });
  assert.equal(JSON.parse(read(on, "cleanup/config.json")).seeds, "cleanup/seeds.json");
});

test("guesses sources from the top-level folders holding code, under a TODO", () => {
  const dir = repo(
    {},
    {
      "app/page.tsx": "",
      "components/ui/button.tsx": "",
      "lib/db.ts": "",
      "e2e/home.spec.ts": "",
      "scripts/wt.mjs": "",
      "docs/a.md": "",
      "types/env.d.ts": "",
      "__tests__/a.test.ts": "",
    },
  );
  assert.equal(install(dir, "--helper", "lib/doors.ts").status, 0);
  assert.deepEqual(doorsConfig(dir).sources, ["app", "components", "lib"]);
  assert.match(read(dir, "doors/config.json"), /\/\/ TODO: sources are guessed.*\n\s*"sources"/);
});

test("keeps src as the source folder when the repo has one", () => {
  const dir = repo({}, { "src/index.ts": "", "lib/other.ts": "" });
  assert.equal(install(dir).status, 0);
  assert.deepEqual(doorsConfig(dir).sources, ["src"]);
});

test("leaves the test and the e2e recorder out when the repo has no vitest, jest or playwright", () => {
  const dir = repo({});
  assert.equal(install(dir).status, 0);
  assert.ok(fs.existsSync(path.join(dir, "src/lib/doors.ts")));
  assert.ok(!fs.existsSync(path.join(dir, "src/lib/doors.test.ts")));
  assert.ok(!fs.existsSync(path.join(dir, "e2e/doorRequests.ts")));
});

test("writes the helper's test for Jest, reading describe, expect and it from @jest/globals", () => {
  const dir = repo({ devDependencies: { jest: "^30" } });
  assert.equal(install(dir).status, 0);
  const text = read(dir, "src/lib/doors.test.ts");
  assert.match(text, /^import \{ describe, expect, it \} from "@jest\/globals";$/m);
  assert.doesNotMatch(text, /vitest/);
});

test("keeps files that exist unless --force, and names them", () => {
  const dir = repo();
  fs.mkdirSync(path.join(dir, "doors"));
  fs.writeFileSync(path.join(dir, "doors/flags.json"), '{ "flags": [1] }');
  const r = install(dir);
  assert.equal(r.status, 0);
  assert.equal(read(dir, "doors/flags.json"), '{ "flags": [1] }');
  assert.match(r.stdout, /kept doors\/flags\.json/);
  assert.equal(install(dir, "--force").status, 0);
  assert.deepEqual(JSON.parse(read(dir, "doors/flags.json")), { flags: [] });
});

test("--helper and --fixture move the scaffolded files and the config follows", () => {
  const dir = repo();
  assert.equal(install(dir, "--helper", "app/lib/sign.ts", "--fixture", "tests/e2e/doorRequests.ts").status, 0);
  assert.ok(fs.existsSync(path.join(dir, "app/lib/sign.ts")));
  assert.ok(fs.existsSync(path.join(dir, "app/lib/sign.test.ts")));
  assert.match(read(dir, "app/lib/sign.test.ts"), /from "\.\/sign"/);
  assert.ok(fs.existsSync(path.join(dir, "tests/e2e/doorRequests.ts")));
  assert.equal(doorsConfig(dir).helper, "app/lib/sign.ts");
});

import { execFileSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { registryRefusal, unsetRegistryVars } from "../lib/isolation/registry.ts";
import { assess } from "../lib/adopt/assess.ts";
import { tmpDir } from "./helpers.ts";

test("a registry config's unset token is named, and a 401 install says the registry needs it", () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, ".npmrc"), "@bishs-rv:registry=https://npm.pkg.github.com\n//npm.pkg.github.com/:_authToken=${GITHUB_TOKEN}\n");
  assert.deepEqual(unsetRegistryVars(dir, {}), [{ file: ".npmrc", name: "GITHUB_TOKEN" }]);
  assert.deepEqual(unsetRegistryVars(dir, { GITHUB_TOKEN: "x" }), []);
  assert.match(registryRefusal("npm error code E401\nnpm error 401 Unauthorized", dir, {}) ?? "", /the package registry needs a token: \.npmrc reads \$\{GITHUB_TOKEN\}, and GITHUB_TOKEN is not set here/);
  assert.equal(registryRefusal("npm error code ERESOLVE", dir, {}), null);
});

test("assess names a generated file tracked code imports and git ignores", () => {
  const repo = tmpDir();
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  fs.mkdirSync(path.join(repo, "lib/errors"), { recursive: true });
  fs.writeFileSync(path.join(repo, ".gitignore"), "lib/errors/route-manifest.ts\n");
  fs.writeFileSync(path.join(repo, "lib/errors/route-manifest.ts"), "export const routes = [];\n");
  fs.writeFileSync(path.join(repo, "lib/errors/sanitize.ts"), "import { routes } from './route-manifest';\n");
  execFileSync("git", ["add", "-A"], { cwd: repo });
  const a = assess(repo);
  assert.deepEqual(a.generated, ["lib/errors/route-manifest.ts"]);
  assert.ok(a.todo.some((t) => t.startsWith("lib/errors/route-manifest.ts is git-ignored and imported by tracked code")));
});

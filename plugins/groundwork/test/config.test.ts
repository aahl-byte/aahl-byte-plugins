import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { parseJsonc, readConfig, readConfigAt } from "../lib/config.ts";
import { PLUGIN, fakeIo, fail, ok, tmpDir } from "./helpers.ts";

test("comments and trailing commas are dropped; the same characters inside strings are kept", () => {
  const text = `// header
  {
    /* block */ "url": "https://example.com//x", // trailing note
    "list": ["a, ]", "b",],
    "quote": "say \\"hi\\" // not a comment",
  }`;
  assert.deepEqual(parseJsonc(text), { url: "https://example.com//x", list: ["a, ]", "b"], quote: 'say "hi" // not a comment' });
});

test("every example config parses as JSONC", () => {
  for (const f of fs.readdirSync(path.join(PLUGIN, "examples/configs"))) {
    const cfg = parseJsonc(fs.readFileSync(path.join(PLUGIN, "examples/configs", f), "utf8"));
    assert.ok((cfg as { commands?: unknown }).commands, f);
  }
});

test("the working tree's config is read from .groundwork/config.jsonc, and a missing one says to adopt", () => {
  const repo = tmpDir();
  assert.throws(() => readConfig(repo), /run \/groundwork:adopt/);
  fs.mkdirSync(path.join(repo, ".groundwork"));
  fs.writeFileSync(path.join(repo, ".groundwork/config.jsonc"), '// mine\n{ "commands": { "test": ["npm", "test"] }, }');
  assert.deepEqual(readConfig(repo), { commands: { test: ["npm", "test"] } });
});

test("a config at a ref comes from git show, and a ref without one is an error naming the ref", async () => {
  const { io, calls } = fakeIo({ run: (_program, args) => (args[1] === "origin/cleanup:.groundwork/config.jsonc" ? ok('{"cleanup":{}}') : fail()) });
  assert.deepEqual(await readConfigAt(io, "/repo", "origin/cleanup"), { cleanup: {} });
  assert.deepEqual([calls[0].program, ...calls[0].args], ["git", "show", "origin/cleanup:.groundwork/config.jsonc"]);
  await assert.rejects(readConfigAt(io, "/repo", "origin/main"), /not committed at origin\/main/);
});

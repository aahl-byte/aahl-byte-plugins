import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { parseJsonc, readConfig } from "../lib/config.ts";
import { PLUGIN, linkProject, tmpDir } from "./helpers.ts";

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

test("the config is read from the project store a todo link names, and a missing one says to adopt or link", () => {
  const repo = tmpDir();
  assert.throws(() => readConfig(repo), /run `todo link`/);
  const store = linkProject(repo);
  assert.throws(() => readConfig(repo), /run \/groundwork:adopt/);
  fs.writeFileSync(path.join(store, "config.jsonc"), '// mine\n{ "commands": { "test": ["npm", "test"] }, }');
  assert.deepEqual(readConfig(repo), { commands: { test: ["npm", "test"] } });
  assert.equal(store, path.join(process.env.GROUNDWORK_DATA!, `p-${path.basename(repo)}`));
});

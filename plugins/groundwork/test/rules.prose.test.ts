import { execFileSync, spawnSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { runCheck, type Failure } from "../lib/gate/check.ts";
import { proseLines } from "../lib/rules/comments/executed.ts";
import { readComments } from "../lib/rules/comments/scan.ts";
import { prove } from "../lib/rules/prove.ts";
import { lowerBaselines, startBaseline } from "../lib/rules/ratchet.ts";
import { loadRules, rulesDir } from "../lib/rules/registry.ts";
import type { GateStep } from "../lib/types.ts";
import { PLUGIN, linkProject, tmpDir } from "./helpers.ts";

const git = (repo: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo });

function write(repo: string, rel: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
  fs.writeFileSync(path.join(repo, rel), text);
}

function repoWithProseRules(committed: Record<string, string> = {}): string {
  const repo = tmpDir();
  git(repo, "init", "-q", "-b", "main");
  for (const [file, text] of Object.entries({ ".gitignore": ".TODO\n", ...committed })) write(repo, file, text);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  linkProject(repo, {});
  for (const file of ["no-code-comments.mjs", "no-new-documents.mjs"]) fs.cpSync(path.join(PLUGIN, "examples/rules", file), path.join(rulesDir(repo), file));
  return repo;
}

async function refusals(repo: string, steps: GateStep[] = ["rules"]): Promise<Failure[]> {
  const report = await runCheck(repo, {}, { base: "main", baseRef: "main", steps, output: "stderr" });
  return report.steps.flatMap((s) => s.failures ?? []);
}

const placesOf = (failures: Failure[]) => failures.map((f) => [f.rule, f.file, f.line]);

async function proseIn(file: string, text: string, allow: RegExp[] = [], decorators: string[] = []): Promise<string[]> {
  const dir = tmpDir();
  write(dir, file, text);
  return (await readComments([path.join(dir, file)], decorators)).flatMap((read) => proseLines(read, allow).map(({ line, text }) => `${line} ${text}`));
}

test("the prose rules load and are proven against their fixtures", async () => {
  const repo = repoWithProseRules();
  const registry = await loadRules(repo);
  assert.deepEqual(registry.problems, []);
  assert.deepEqual(registry.rules.map((r) => r.id), ["no-code-comments", "no-new-documents"]);
  for (const rule of registry.rules) {
    const proof = await prove(rule, repo);
    assert.equal(proof.ok, true, JSON.stringify([...proof.fails.filter((s) => s.result === "passed"), ...proof.passes.filter((s) => s.result === "failed")]));
  }
});

test("a change that adds a code comment is refused by file and line, and comments already on the base are left alone", async () => {
  const repo = repoWithProseRules({ "old.ts": "// from before\nexport const old = 1;\n" });
  assert.deepEqual(await refusals(repo), []);
  write(repo, "src/save.ts", "export const save = 1;\n// the caller already checks\n");
  const failures = await refusals(repo);
  assert.deepEqual(placesOf(failures), [["no-code-comments", "src/save.ts", 2]]);
  assert.equal(failures[0].message, "comment: // the caller already checks");
});

test("a change that adds only a comment a tool executes is accepted", async () => {
  const repo = repoWithProseRules();
  write(repo, "src/save.ts", "// @ts-expect-error\nsave(row);\n");
  assert.deepEqual(await refusals(repo), []);
});

test("wrapping code already on the base in a block comment is refused", async () => {
  const repo = repoWithProseRules({ "save.ts": "check(row);\nsave(row);\n" });
  write(repo, "save.ts", "/*\ncheck(row);\n*/\nsave(row);\n");
  assert.deepEqual(placesOf(await refusals(repo)), [["no-code-comments", "save.ts", 1]]);
});

test("adding or modifying a document is refused, deleting one is accepted, and a rename is refused at its new path", async () => {
  const repo = repoWithProseRules({ "docs/old.md": "# Old\n\nA document long enough for git to see its rename.\n", "README.md": "# App\n" });
  write(repo, "docs/new.md", "# Why\n");
  assert.deepEqual(placesOf(await refusals(repo)), [["no-new-documents", "docs/new.md", undefined]]);

  fs.rmSync(path.join(repo, "docs/new.md"));
  fs.appendFileSync(path.join(repo, "README.md"), "More.\n");
  assert.deepEqual(placesOf(await refusals(repo)), [["no-new-documents", "README.md", undefined]]);

  git(repo, "checkout", "-q", "README.md");
  git(repo, "mv", "docs/old.md", "docs/renamed.md");
  assert.deepEqual(placesOf(await refusals(repo)), [["no-new-documents", "docs/renamed.md", undefined]]);

  git(repo, "rm", "-q", "-f", "docs/renamed.md");
  assert.deepEqual(await refusals(repo), []);
  git(repo, "commit", "-q", "-m", "delete the document");
  assert.deepEqual(await refusals(repo), []);
});

test("with a baseline, old comments may move and fall, and a new or longer one is refused in the file that gained it", async () => {
  const repo = repoWithProseRules({ "a.sql": "/*\n * Reads a row.\n */\nSELECT 1; -- first\n", "b.sql": "-- first\nSELECT 2;\n" });
  assert.equal((await startBaseline(repo, {}, await loadRules(repo), "no-code-comments")).baseline, 4);
  const ratchet = () => refusals(repo, ["rules", "ratchet"]);

  fs.rmSync(path.join(repo, "a.sql"));
  write(repo, "moved.sql", "/*\n * Reads a row.\n */\nSELECT 1, now(); -- first\n");
  assert.deepEqual(await ratchet(), []);

  write(repo, "moved.sql", "/*\n * Reads a row.\n * The caller already checks it.\n */\nSELECT 1; -- first\n");
  assert.deepEqual(placesOf(await ratchet()), [["no-code-comments", "moved.sql", 3]]);

  git(repo, "checkout", "-q", "a.sql");
  fs.rmSync(path.join(repo, "moved.sql"));
  write(repo, "z.sql", "-- first\nSELECT 3;\n");
  assert.deepEqual(placesOf(await ratchet()), [["no-code-comments", "z.sql", 1]]);

  fs.rmSync(path.join(repo, "a.sql"));
  fs.rmSync(path.join(repo, "z.sql"));
  assert.equal((await lowerBaselines(repo, {}, await loadRules(repo))).rules[0].baseline, 1);
});

const PROSE: [string, string, string[]][] = [
  ["a.ts", "const a = 'x // y'; // z\nconst b = /[/]\\/\\/ q/;\nconst c = `//${b /* in */}//`;", ["1 // z", "3 /* in */"]],
  ["a.tsx", "const A = () => <p title=\"// t\">// text {/* note */} /* text */ it's</p>; // end", ["1 /* note */", "1 // end"]],
  ["a.js", "#!/usr/bin/env node\n/** Saves. */\n/** @type {string} */\nlet a;", ["2 /** Saves. */"]],
  ["a.ts", "/** @type {string} */\nlet a;", ["1 /** @type {string} */"]],
  ["a.ts", "/**\n * @jest-environment jsdom\n * Needs a DOM.\n */", ["1 /** @jest-environment jsdom", "3 * Needs a DOM."]],
  ["a.ts", "// eslint-disable no-console\n/* eslint-disable\n  no-console,\n  no-alert */", ["1 // eslint-disable no-console"]],
  ["a.ts", "// Copyright (c) 2026 Example Inc.\n// The caller already checks.\nsave();", ["2 // The caller already checks."]],
  ["a.sql", "SELECT 'it''s -- x', E'\\'--', $$-- y$$ -- z\nFROM t; /* a\n b */", ["1 -- z", "2 /* a", "3 b */"]],
  ["a.sql", "CREATE FUNCTION f() AS $fn$\nBEGIN\n  EXECUTE '-- q'; -- run\nEND $fn$; -- done\n/*+ SeqScan(t) */ SELECT 1;", ["3 -- run", "4 -- done"]],
  ["a.sh", "#!/bin/bash\necho \"${x%\"${x##*[![:space:]]}\"} # no\" a#b $'it\\'s # no' # yes\nx=\"$(\n  cat <<'EOF' # head\n# no \"\nEOF\n  run # inner\n)\"\n", ["2 # yes", "4 # head", "7 # inner"]],
  ["hook", "#!/usr/bin/env bash\n# why\nrun", ["2 # why"]],
  ["a.css", "a { background: url(http://x/*.png) } /* why */\n/* stylelint-disable-next-line color-no-hex */", ["1 /* why */"]],
  ["a.scss", "a { background: url(//x.test) } // why", ["1 // why"]],
  ["a.py", "x = f\"{y}#\"  # why\n# /// script\n# dependencies = [\"yaml\"]\n# ///\n", ["1 # why"]],
  ["a.py", "'''Saves rows.\n\nThe caller checks.'''\ndef f():\n    x = 'kept'\n    'why'\n", ["1 '''Saves rows.", "3 The caller checks.'''", "6 'why'"]],
  ["a.py", "class A:\n    'Read.'\n    def n(self):\n        'Not read.'\n        return self.__doc__\ndef g():\n    'Read.'\nprint(g.__doc__)\n", ["4 'Not read.'"]],
  ["a.py", "from mcp.server import FastMCP\nserver = FastMCP()\n@server.tool()\ndef g():\n    'Read.'\n@cache\ndef h():\n    'Not read.'\n", ["8 'Not read.'"]],
  ["a.py", "@server.tool()\ndef g():\n    'No framework is imported.'\n", ["3 'No framework is imported.'"]],
  ["a.sql", "q := 'x' || '\n  -- why\n  LEFT JOIN t ON t.a = ''b -- c''\n';\nCOMMENT ON TABLE t IS 'Rows\n-- select\nselect by hand';\nSELECT 'a -- b';", ["2 -- why"]],
  ["a.yml", "# why\na: 'x # y' # one\nb: it's # two\nc: [\"# no\", x#y] # three\nd: http://x/#y\n", ["1 # why", "2 # one", "3 # two", "4 # three"]],
  ["a.yml", "- text: | # head\n    # kept text\n  next: 1 # one\n- run: |\n    echo '# no'\n    # shell\n    # shellcheck disable=SC2086\n- |\n  # kept\n# yamllint disable rule:line-length\n", ["1 # head", "3 # one", "6 # shell"]],
  ["a.html", "<p title='<!-- no -->'>// no</p>\n<!-- why\n more -->\n<style>a { color: red } /* css */</style>\n<script type=\"module\">\nf('// no'); // js\n</script>\n<script type=\"text/x-template\">// no</script><!--ssr-outlet-->", ["2 <!-- why", "3 more -->", "4 /* css */", "6 // js"]],
  ["Dockerfile", "# syntax=docker/dockerfile:1\n# why\nFROM a#b\nRUN one \\\n  # inside\n  && two '# no' # trailing\nRUN [\"echo\", \"a # b\"]\nCOPY <<EOF /x\n# file text\nEOF\nRUN <<EOF\n# script\nEOF\nENV A=\"b # c\"", ["2 # why", "5 # inside", "6 # trailing", "12 # script"]],
  ["a.toml", "a = 1 # why", []],
];

test("each language's comments are told from its strings, and only the lines no tool executes are prose", async () => {
  for (const [file, text, prose] of PROSE) assert.deepEqual(await proseIn(file, text), prose, `${file}: ${text}`);
});

test("a reason comment is accepted only where a test-cost guard reads it", async () => {
  const extended = "const groups = base.extend({});\n// browser: only a page fires it\ngroups('saves', f);";
  for (const read of ["// browser: only a page fires it\ntest('saves', f);", "test.slow(); // slow: the export takes 8 s", "# sleep: nothing to await\ntime.sleep(3)", extended]) {
    assert.deepEqual(await proseIn(read.startsWith("#") ? "a.py" : "a.ts", read), [], read);
  }
  assert.deepEqual(await proseIn("a.ts", "// slow: the server is far away\nsave(row);"), ["1 // slow: the server is far away"]);
  assert.deepEqual(await proseIn("a.ts", "// slow: test.slow() is needed\nsave(row);"), ["1 // slow: test.slow() is needed"]);
});

test("a comment the repo allows passes when the pattern matches all of it", async () => {
  const header = [/^(?:LOD [1-4] \| \w+)$/];
  assert.deepEqual(await proseIn("a.ts", "// LOD 2 | Feature\nsave();", header), []);
  assert.deepEqual(await proseIn("a.ts", "// LOD 2 | Feature, unfinished\nsave();", header), ["1 // LOD 2 | Feature, unfinished"]);
});

test("a Python file that does not parse is a finding, never a silent pass", () => {
  const dir = tmpDir();
  write(dir, "broken.py", "def f():\n    return (1\n  # why\n");
  const run = spawnSync(process.execPath, [path.join(PLUGIN, "bin/groundwork.mjs"), "comments", path.join(dir, "broken.py")], { encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.match(run.stdout, /broken\.py unreadable: python3 could not parse it/);
});

test("a docstring the repo's own decorator registers passes when the rule names the decorator", async () => {
  const text = "@registry.tool\ndef save():\n    'Saves a row.'\n";
  assert.deepEqual(await proseIn("a.py", text), ["3 'Saves a row.'"]);
  assert.deepEqual(await proseIn("a.py", text, [], ["tool"]), []);
});

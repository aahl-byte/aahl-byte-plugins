import { execFileSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { runCheck } from "../lib/gate/check.ts";
import { sourcesOf, specOwners } from "../lib/gate/steps/spec-owner.ts";
import type { Config } from "../lib/types.ts";
import { linkProject, tmpDir } from "./helpers.ts";

const spec = (sources: string[]) => `---\ntitle: x\nsources:\n${sources.map((s) => `  - ${s}`).join("\n")}\ntags: [x]\n---\n# X\n`;

function repoWithSpecs(): string {
  const repo = tmpDir();
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo });
  git("init", "-q", "-b", "main");
  const files: Record<string, string> = {
    ".gitignore": ".TODO\n",
    "specs/ARCHITECTURE.md": spec(["components/**", "lib/**"]),
    "specs/FORMS.md": spec(["components/form/**", "lib/hooks/useUnsavedChangesGuard.ts"]),
    "specs/AUTH.md": spec(["lib/auth/**"]),
    "components/form/Field.tsx": "x\n",
    "components/Nav.tsx": "x\n",
    "lib/hooks/useUnsavedChangesGuard.ts": "x\n",
    "lib/auth/session.ts": "x\n",
    "README.md": "x\n",
  };
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
    fs.writeFileSync(path.join(repo, f), text);
  }
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  linkProject(repo, {});
  return repo;
}

const check = (repo: string, cfg: Config = {}) => runCheck(repo, cfg, { base: "main", baseRef: "main", steps: ["specOwner"] });
const touch = (repo: string, ...files: string[]) => files.forEach((f) => fs.appendFileSync(path.join(repo, f), "y\n"));

test("a spec's sources come from its frontmatter, as a block list or a flow list", () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, "a.md"), spec(["lib/**", "'app/x.ts'"]));
  fs.writeFileSync(path.join(dir, "b.md"), "---\nsources: [a/**, b.ts]\n---\n");
  fs.writeFileSync(path.join(dir, "c.md"), "# no frontmatter\n");
  assert.deepEqual([sourcesOf(path.join(dir, "a.md")), sourcesOf(path.join(dir, "b.md")), sourcesOf(path.join(dir, "c.md"))], [["lib/**", "app/x.ts"], ["a/**", "b.ts"], []]);
});

test("only the most specific owning spec must change, once per spec, and files no spec owns pass", async () => {
  const repo = repoWithSpecs();
  touch(repo, "components/form/Field.tsx", "lib/hooks/useUnsavedChangesGuard.ts", "lib/auth/session.ts", "README.md");
  const r = await check(repo);
  assert.deepEqual(
    r.steps[0].failures?.map((f) => f.message),
    ["specs/FORMS.md owns components/form/Field.tsx, lib/hooks/useUnsavedChangesGuard.ts, which changed, and the spec did not", "specs/AUTH.md owns lib/auth/session.ts, which changed, and the spec did not"],
  );
  touch(repo, "specs/FORMS.md", "specs/AUTH.md");
  assert.equal((await check(repo)).ok, true, "the broader ARCHITECTURE.md never has to change");
});

test("a change of only specs has nothing to own, and gate.specOwner.specs names where specs live", async () => {
  const repo = repoWithSpecs();
  touch(repo, "specs/AUTH.md");
  assert.deepEqual((await check(repo)).steps[0].skipped, "no changed file a spec could own");
  touch(repo, "components/Nav.tsx");
  assert.equal((await check(repo, { gate: { specOwner: { specs: ["docs/**/*.md"] } } })).ok, true);
});

test("no spec owns a test, an e2e spec or prose for agents, unless gate.specOwner.exclude says otherwise", async () => {
  const repo = repoWithSpecs();
  for (const f of ["components/form/Field.test.tsx", "e2e/form.spec.ts", "lib/CLAUDE.md"]) {
    fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
    fs.writeFileSync(path.join(repo, f), "x\n");
  }
  assert.deepEqual((await check(repo)).steps[0].skipped, "no changed file a spec could own");
  const owned = await check(repo, { gate: { specOwner: { exclude: [] } } });
  assert.deepEqual(owned.steps[0].failures?.map((f) => f.message), [
    "specs/FORMS.md owns components/form/Field.test.tsx, which changed, and the spec did not",
    "specs/ARCHITECTURE.md owns lib/CLAUDE.md, which changed, and the spec did not",
  ]);
});

test("gate.specOwner.unowned adds globs no spec owns to the defaults, so a listed file passes while the rest stay owned", async () => {
  const repo = repoWithSpecs();
  for (const f of ["lib/notices/new-thing.ts", "components/form/Field.test.tsx"]) {
    fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
    fs.writeFileSync(path.join(repo, f), "x\n");
  }
  touch(repo, "lib/auth/session.ts");
  const r = await check(repo, { gate: { specOwner: { unowned: ["lib/notices/*.ts"] } } });
  assert.deepEqual(r.steps[0].failures?.map((f) => f.message), ["specs/AUTH.md owns lib/auth/session.ts, which changed, and the spec did not"]);
});

test("specOwners maps each file to its owning specs, read at a ref or in the working tree, leaving out what no spec may own", () => {
  const repo = repoWithSpecs();
  fs.writeFileSync(path.join(repo, "specs/FORMS.md"), spec(["components/**"]));
  const files = ["components/form/Field.tsx", "lib/auth/session.ts", "components/form/Field.test.tsx", "docs/x.md"];
  assert.deepEqual([...specOwners(repo, {}, files, { ref: "main" })], [
    ["components/form/Field.tsx", ["specs/FORMS.md"]],
    ["lib/auth/session.ts", ["specs/AUTH.md"]],
    ["docs/x.md", []],
  ]);
  assert.deepEqual(specOwners(repo, {}, ["components/form/Field.tsx"]).get("components/form/Field.tsx"), ["specs/ARCHITECTURE.md", "specs/FORMS.md"], "the working tree's FORMS.md ties with ARCHITECTURE.md");
});

const words = (repo: string, cfg: Config = {}) => runCheck(repo, cfg, { base: "main", baseRef: "main", steps: ["specWords"] });
const SENTENCE = "Fields read their params from the URL.";

/** repoWithSpecs with a sentence in FORMS.md committed, then Field.tsx changed and FORMS.md's body set to `body`. */
async function formsChange(body: string): Promise<string> {
  const repo = repoWithSpecs();
  fs.appendFileSync(path.join(repo, "specs/FORMS.md"), `\n${SENTENCE}\n`);
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "sentence"], { cwd: repo });
  touch(repo, "components/form/Field.tsx");
  fs.writeFileSync(path.join(repo, "specs/FORMS.md"), fs.readFileSync(path.join(repo, "specs/FORMS.md"), "utf8").replace(`${SENTENCE}\n`, body));
  return repo;
}

test("an owner spec whose edit only puts a path into a sentence describes nothing new, and fails specWords", async () => {
  const repo = await formsChange("Fields read their params from the URL, in `components/form/params.ts`.\n");
  assert.deepEqual((await words(repo)).steps[0].failures, [
    {
      rule: "specWords",
      file: "specs/FORMS.md",
      message: "specs/FORMS.md changed but describes nothing new about components/form/Field.tsx: it adds 1 word besides paths, of the 3 gate.specOwner.minNewWords asks",
      fix: "say in specs/FORMS.md what components/form/Field.tsx now does, or tag the change if it alters no behavior",
    },
  ]);
});

test("an owner spec that adds a sentence passes specWords, and minNewWords sets how many words it needs", async () => {
  const repo = await formsChange(`${SENTENCE}\nA field keeps the last value it saved.\n`);
  assert.equal((await words(repo)).ok, true);
  assert.equal((await words(repo, { gate: { specOwner: { minNewWords: 10 } } })).ok, false);
});

test("specWords counts no words from the front matter, and leaves a spec that did not change to specOwner", async () => {
  const repo = await formsChange(`${SENTENCE}\n`);
  const file = path.join(repo, "specs/FORMS.md");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("title: x", "title: forms bound to the hook form library"));
  assert.equal((await words(repo)).ok, false);
  const untouched = repoWithSpecs();
  touch(untouched, "components/form/Field.tsx");
  assert.deepEqual((await words(untouched)).steps[0].skipped, "no changed file whose owning spec changed");
});

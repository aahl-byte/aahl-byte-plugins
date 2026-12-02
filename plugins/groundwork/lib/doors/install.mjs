#!/usr/bin/env node
// Scaffolds the door machinery into a repo: the signing helper, the e2e request recorder, an empty flag file and, with
// --cleanup, the cleanup configs.
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_CONFIG } from "./config.mjs";

export const meta = {
  why: "Puts the signing helper, request recorder, empty flag registry and cleanup config into a repo in one step, so every repo starts from the same files.",
  layer: "design",
  takes: ["check-door-flags"],
};

const TEMPLATES = path.resolve(import.meta.dirname, "..", "..", "templates", "doors");

const HELP = `doors install: scaffold the door machinery into a repo

  groundwork doors install --repo <dir> [--helper src/lib/doors.ts] [--fixture e2e/doorRequests.ts]
                            [--door-folder <dir>]... [--cleanup] [--force]

Writes the signing helper (and its test when the repo uses Vitest or Jest), the Playwright
request recorder (when the repo uses @playwright/test), doors/config.json with its sources
guessed from the repo's code folders, and an empty doors/flags.json. --cleanup adds
cleanup/config.json and an empty cleanup/seeds.json. Existing files are kept unless --force.`;

function parseArgs(argv) {
  const out = { doorFolders: [], helper: "src/lib/doors.ts", fixture: "e2e/doorRequests.ts" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    if (a === "--repo") out.repo = path.resolve(next());
    else if (a === "--helper") out.helper = next();
    else if (a === "--fixture") out.fixture = next();
    else if (a === "--door-folder") out.doorFolders.push(next());
    else if (a === "--cleanup") out.cleanup = true;
    else if (a === "--force") out.force = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else throw new Error(`unknown argument ${a}`);
  }
  return out;
}

const json = (value) => JSON.stringify(value, null, 2) + "\n";

/** `value` as JSON with a TODO comment above its top-level `key`, for a person to settle. */
const jsonWithTodo = (value, key, todo) => json(value).replace(`\n  ${JSON.stringify(key)}:`, `\n  // TODO: ${todo}\n  ${JSON.stringify(key)}:`);

function plan(repo, opts) {
  const pkg = fs.existsSync(path.join(repo, "package.json")) ? JSON.parse(fs.readFileSync(path.join(repo, "package.json"), "utf8")) : {};
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const unitRunner = deps.vitest ? "vitest" : deps.jest ? "jest" : null;
  const helperBase = path.basename(opts.helper, path.extname(opts.helper));
  const template = (f) => fs.readFileSync(path.join(TEMPLATES, f), "utf8");
  const files = [[opts.helper, template("doors.ts")]];
  if (unitRunner) {
    const testFile = path.join(path.dirname(opts.helper), `${helperBase}.test.ts`);
    files.push([testFile, helperTest(template("doors.test.ts"), helperBase, unitRunner)]);
  }
  if (deps["@playwright/test"]) files.push([opts.fixture, template("doorRequests.ts")]);
  const config = {
    helper: opts.helper,
    signers: DEFAULT_CONFIG.signers,
    doorFolders: opts.doorFolders.map((p) => ({ path: p, why: "" })),
    sources: guessSources(repo),
    ignore: DEFAULT_CONFIG.ignore,
    requestLog: "test-results/door-requests",
  };
  files.push(["doors/config.json", jsonWithTodo(config, "sources", "sources are guessed from the top-level code folders; keep those holding app code")]);
  files.push(["doors/flags.json", json({ flags: [] })]);
  if (opts.cleanup) {
    files.push(["cleanup/config.json", template("cleanup-config.json")]);
    files.push(["cleanup/seeds.json", json({ seeds: [] })]);
  }
  return files;
}

/** The helper's test, importing the helper by its name and the test functions from the repo's runner. */
function helperTest(text, helperBase, runner) {
  const imported = text.replace('from "./doors"', `from "./${helperBase}"`);
  return runner === "jest" ? imported.replace('from "vitest"', 'from "@jest/globals"') : imported;
}

/** Top-level folders that hold code other than app code. */
const NOT_SOURCES = new Set(["node_modules", "e2e", "test", "tests", "scripts", "docs", "public", "dist", "build", "out", "coverage", "migrations"]);

/** src when the repo has it, else each top-level folder holding code that is not a test or a type declaration. */
function guessSources(repo) {
  if (fs.existsSync(path.join(repo, "src"))) return ["src"];
  const found = fs
    .readdirSync(repo, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !/^[._]/.test(d.name) && !NOT_SOURCES.has(d.name))
    .map((d) => d.name)
    .filter((name) => holdsCode(path.join(repo, name)))
    .sort();
  return found.length ? found : ["src"];
}

const isCode = (file) => DEFAULT_CONFIG.extensions.includes(path.extname(file)) && !/\.(test|spec)\.[^.]+$|\.d\.ts$/.test(file);

function holdsCode(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory() ? holdsCode(abs) : isCode(entry.name)) return true;
  }
  return false;
}

function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help || !opts.repo) {
    console.log(HELP);
    return opts.help ? 0 : 2;
  }
  for (const [rel, content] of plan(opts.repo, opts)) {
    const abs = path.join(opts.repo, rel);
    if (fs.existsSync(abs) && !opts.force) {
      console.log(`kept ${rel}`);
      continue;
    }
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
    console.log(`wrote ${rel}`);
  }
  console.log(`
next:
  - give each door folder in doors/config.json a one-line why, and settle the TODO on its sources
  - add the recorder as an auto fixture: recordDoorRequests({ context, baseURL }, provide, testInfo), naming Playwright's fixture callback provide, since react-hooks lint reads use() as a hook
  - run the checker in the gate: groundwork doors check --report-only --files <changed files>`);
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  process.stderr.write(`doors install: ${e.message}\n`);
  process.exitCode = 2;
}

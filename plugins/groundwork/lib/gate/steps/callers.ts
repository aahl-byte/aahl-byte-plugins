// The callers step: when a change alters an exported signature, a sample of the export's callers must be in the
// tests that ran for the change.
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Failure } from "../check.ts";
import { changedExports, exportShapes, type ChangedExport } from "../exports.ts";
import { changeGraph, importersOf, isCode, type ImportGraph } from "../imports.ts";
import { fileMatcher, relatedTests, testGlobs } from "../test-files.ts";
import type { ChangeStep } from "./index.ts";

const DEFAULT_SAMPLE = 3;

export const callers: ChangeStep = async ({ checkout, cfg, change, opts }) => {
  const isTest = fileMatcher(testGlobs(cfg));
  const code = change.files.filter((f) => isCode(f) && !isTest(f));
  // each file at the base, and as the change leaves it: in the working tree, or in the index when staged
  const before = blobs(checkout, code.map((f) => `${change.base}:${f}`));
  const after = opts.staged ? blobs(checkout, code.map((f) => `:${f}`)) : code.map((f) => readIfPresent(path.join(checkout, f)));
  const altered = code.flatMap((file, i) => alteredExports(file, before[i], after[i]).map((exp) => ({ file, ...exp })));
  if (!altered.length) return { skipped: "no exported signature changed" };
  const graph = changeGraph(checkout, change);
  const ran = relatedTests(graph, change.files, isTest);
  const size = cfg.gate?.callers?.sample ?? DEFAULT_SAMPLE;
  const failures: Failure[] = [];
  for (const exp of altered) {
    const all = callersOf(graph, exp.file, exp.name).filter((f) => !isTest(f));
    const sampled = sample(all, size, `${exp.file}#${exp.name}`);
    const untested = sampled.filter((caller) => !inRanTest(graph, caller, ran));
    if (untested.length) failures.push(untestedCallers(exp, sampled.length, all.length, untested));
  }
  return failures;
};

/**
 * The exports of `file` that the change removed or whose signature it changed. A file new to the change (no
 * `before`), or one that doesn't parse, has none here: nobody calls it yet, and the typecheck reports a parse error.
 */
function alteredExports(file: string, before: string | null, after: string | null): ChangedExport[] {
  if (before === null) return [];
  const was = exportShapes(before, file);
  const now = exportShapes(after ?? "", file);
  if (!was || !now) return [];
  return changedExports(was, now);
}

function readIfPresent(file: string): string | null {
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
}

/** Each object's text, such as `main:lib/db.ts`, read in one git process; null for one git doesn't have. */
function blobs(checkout: string, objects: string[]): (string | null)[] {
  if (!objects.length) return [];
  const out = execFileSync("git", ["cat-file", "--batch"], { cwd: checkout, input: objects.join("\n") + "\n", maxBuffer: 256 * 1024 * 1024 });
  const texts: (string | null)[] = [];
  let at = 0;
  for (let i = 0; i < objects.length; i++) {
    const headerEnd = out.indexOf(10, at);
    const header = out.toString("utf8", at, headerEnd).split(" ");
    at = headerEnd + 1;
    if (header[1] !== "blob") {
      texts.push(null);
      continue;
    }
    const size = Number(header[2]);
    texts.push(out.toString("utf8", at, at + size));
    at += size + 1;
  }
  return texts;
}

/**
 * The files that import `name` from `file`: by that name, or by taking every name (a namespace import, `require` or
 * dynamic `import()`). A file re-exporting the name passes it on, so its importers of that name are callers too.
 */
export function callersOf(graph: ImportGraph, file: string, name: string): string[] {
  const found = new Set<string>();
  const seen = new Set<string>();
  const visit = (target: string, n: string) => {
    if (seen.has(`${target}#${n}`)) return;
    seen.add(`${target}#${n}`);
    for (const edge of graph.importers.get(target) ?? []) {
      if (edge.reexport) {
        const passedAs = edge.names === "*" ? (edge.exportedAs?.[0] ?? n) : edge.exportedAs?.[edge.names.indexOf(n)];
        if (passedAs) visit(edge.from, passedAs);
      } else if (edge.names === "*" || edge.names.includes(n)) found.add(edge.from);
    }
  };
  visit(file, name);
  found.delete(file);
  return [...found].sort();
}

/** The same `size` callers on every run for the same export, spread across the list rather than its first few. */
function sample(files: string[], size: number, seed: string): string[] {
  const rank = (f: string) => crypto.createHash("sha1").update(`${seed}\0${f}`).digest("hex");
  return files
    .map((f) => [rank(f), f] as const)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(0, size)
    .map(([, f]) => f)
    .sort();
}

/** Whether a test that ran imports `caller`, directly or through others. */
function inRanTest(graph: ImportGraph, caller: string, ran: Set<string>): boolean {
  for (const importer of importersOf(graph, caller).keys()) if (ran.has(importer)) return true;
  return false;
}

function untestedCallers(exp: ChangedExport & { file: string }, sampled: number, total: number, untested: string[]): Failure {
  const was = `${exp.name}${exp.was}`;
  const what = exp.now === null ? `removes the export ${was}` : `changes ${was} to ${exp.name}${exp.now}`;
  return {
    rule: "callers",
    file: exp.file,
    message: `${exp.file} ${what}; ${untested.length} of ${sampled} sampled caller(s) (of ${total}) are in no test that ran: ${untested.join(", ")}`,
    fix: `add or extend a test that imports ${untested.join(" and ")}, so each runs against the ${exp.now === null ? "removal" : "new signature"}`,
  };
}

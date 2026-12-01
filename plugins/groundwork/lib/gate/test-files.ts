// What the gate counts as a test file, and which tests the related-test run picks for a change.
import path from "node:path";
import { importersOf, type ImportGraph } from "./imports.ts";
import type { Config } from "../types.ts";

export const DEFAULT_TEST_GLOBS = ["**/*.{test,spec}.{ts,tsx,js,jsx,mjs,cjs,mts,cts}", "**/__tests__/**"];

/**
 * Whether a file matches any of `globs`, answered once per file, since the graph asks about the same files often.
 * A glob's literal leading folders rule most files out before the slower glob match runs.
 */
export function fileMatcher(globs: string[]): (file: string) => boolean {
  const compiled = globs.map((glob) => ({ glob, prefix: literalPrefix(glob) }));
  const seen = new Map<string, boolean>();
  return (file) => {
    let hit = seen.get(file);
    if (hit === undefined) seen.set(file, (hit = compiled.some(({ glob, prefix }) => file.startsWith(prefix) && path.matchesGlob(file, glob))));
    return hit;
  };
}

/** The folders a glob names before its first wildcard, such as `e2e/` for `e2e/*.spec.ts`. */
function literalPrefix(glob: string): string {
  const segments = glob.split("/");
  const literal = segments.slice(0, -1).findIndex((s) => /[*?[\]{}!]/.test(s));
  const folders = literal < 0 ? segments.slice(0, -1) : segments.slice(0, literal);
  return folders.map((s) => `${s}/`).join("");
}

/** The globs naming test files: `gate.relatedTest.tests`, or the usual test and spec names. */
export function testGlobs(cfg: Config): string[] {
  return cfg.gate?.relatedTest?.tests ?? DEFAULT_TEST_GLOBS;
}

/**
 * The tests `testRelated` runs for a change, as `jest --findRelatedTests` picks them: each changed test file, and each
 * test file that imports a changed file directly or through others, type-only imports included.
 */
export function relatedTests(graph: ImportGraph, changed: string[], isTest: (file: string) => boolean): Set<string> {
  const ran = new Set(changed.filter((f) => graph.files.has(f) && isTest(f)));
  for (const file of changed) {
    for (const importer of importersOf(graph, file, { types: true }).keys()) if (isTest(importer)) ran.add(importer);
  }
  return ran;
}

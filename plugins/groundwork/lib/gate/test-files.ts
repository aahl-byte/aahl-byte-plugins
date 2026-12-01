// What the gate counts as a test file, and which tests the related-test run picks for a change.
import path from "node:path";
import { importersOf, type ImportGraph } from "./imports.ts";
import type { Config } from "../types.ts";

export const DEFAULT_TEST_GLOBS = ["**/*.{test,spec}.{ts,tsx,js,jsx,mjs,cjs,mts,cts}", "**/__tests__/**"];

export const matchesAny = (file: string, globs: string[]) => globs.some((g) => path.matchesGlob(file, g));

/** The globs naming test files: `gate.relatedTest.tests`, or the usual test and spec names. */
export function testGlobs(cfg: Config): string[] {
  return cfg.gate?.relatedTest?.tests ?? DEFAULT_TEST_GLOBS;
}

/**
 * The tests `testRelated` runs for a change, as `jest --findRelatedTests` picks them: each changed test file, and each
 * test file that imports a changed file directly or through others, type-only imports included.
 */
export function relatedTests(graph: ImportGraph, changed: string[], tests: string[]): Set<string> {
  const ran = new Set(changed.filter((f) => graph.files.has(f) && matchesAny(f, tests)));
  for (const file of changed) {
    for (const importer of importersOf(graph, file, { types: true }).keys()) if (matchesAny(importer, tests)) ran.add(importer);
  }
  return ran;
}

// The test-cost guards: added lines that make a suite slower fail unless a reason comment says why.
import fs from "node:fs";
import path from "node:path";
import type { AddedLine } from "../diff.ts";
import type { Config } from "../types.ts";

export type GuardId = "browser-test" | "serial" | "sleep" | "trace" | "timeout" | "focus" | "skip";

interface Guard {
  id: GuardId;
  /** the reason comment's prefix, as in `// serial: one DB row per test`; null when no reason excuses the line */
  marker: string | null;
  applies(file: string, cfg: Config): boolean;
  patterns: RegExp[];
  fix: string;
}

export interface GuardFailure {
  guard: GuardId;
  file: string;
  line: number;
  text: string;
  fix: string;
}

const TEST_FILE = /(\.(test|spec)\.[cm]?[jt]sx?$)|((^|\/)test_[^/]*\.py$)|(_test\.(py|go)$)/;
const inSpecDir = (file: string, cfg: Config) => {
  const dir = cfg.e2e?.specDir;
  return !!dir && (file === dir || file.startsWith(`${dir.replace(/\/$/, "")}/`));
};
const isTestFile = (file: string, cfg: Config) => TEST_FILE.test(file) || inSpecDir(file, cfg);
/** A test declared with test, it, or a camelCase name ending in Test, such as an extended groupTest. */
export const TEST_CALL = /^\s*(test|it|[a-z]\w*Test)(\.(only|fixme|fail|slow))?\s*\(/;

/** Names a file binds to an extended test, as in `const groups = test.extend(...)`. */
export function extendedTestNames(fileText: string): string[] {
  return [...fileText.matchAll(/\b(?:const|let|var)\s+(\w+)\s*=\s*\w+\.extend\b/g)].map((m) => m[1]);
}

export function extendedTestCall(fileText: string): RegExp | null {
  const names = extendedTestNames(fileText);
  return names.length ? new RegExp(`^\\s*(${names.join("|")})(\\.(only|fixme|fail|slow))?\\s*\\(`) : null;
}

const RUNNER_CONFIG = /(^|\/)(playwright|vitest|jest)[^/]*\.config\.[cm]?[jt]s$/;

export const GUARDS: Guard[] = [
  {
    id: "focus",
    marker: null,
    applies: isTestFile,
    patterns: [/\b(test|it|describe|[a-z]\w*Test)(\.describe)?\.only\s*\(/, /\bf(it|describe)\s*\(/],
    fix: "Remove .only: a focused test silently skips every other test in its file or run.",
  },
  {
    id: "skip",
    marker: "skip:",
    applies: isTestFile,
    patterns: [/\b(test|it|describe|[a-z]\w*Test)(\.describe)?\.(skip|fixme)\s*\(/, /\bx(it|test|describe)\s*\(/],
    fix: "Make the test pass, or delete it if the behavior is gone. If it must wait, say on what: // skip: <what it waits on>.",
  },
  {
    id: "browser-test",
    marker: "browser:",
    applies: (file, cfg) => inSpecDir(file, cfg) && TEST_FILE.test(file),
    patterns: [TEST_CALL, /^\s*def test_/],
    fix: "Prove it at the cheapest layer that can: a unit test of a pure function, a component render, or a server test. If only a browser can, say what above the test: // browser: <what only a browser proves>.",
  },
  {
    id: "serial",
    marker: "serial:",
    applies: () => true,
    patterns: [
      /\bworkers\s*:\s*[12]\b/,
      /\bfullyParallel\s*:\s*false\b/,
      /\bmode\s*:\s*['"]serial['"]/,
      /\bdescribe\.serial\b/,
      /\bfileParallelism\s*:\s*false\b/,
      /\bmaxWorkers\s*:\s*1\b/,
      /--runInBand\b/,
    ],
    fix: "Give each test its own state (its own rows, a leased database clone, its own port) so tests run in parallel. If shared state truly forces this, name it: // serial: <the shared state>.",
  },
  {
    id: "sleep",
    marker: "sleep:",
    applies: isTestFile,
    patterns: [/\bwaitForTimeout\s*\(/, /\bsetTimeout\s*\([^)]*,\s*\d{2,}\s*\)/, /\btime\.sleep\s*\(/],
    fix: "Await the condition itself (a locator, a response, a fake timer) instead of a fixed wait. If nothing can be awaited, say why: // sleep: <why>.",
  },
  {
    id: "timeout",
    marker: "slow:",
    applies: (file, cfg) => isTestFile(file, cfg) || RUNNER_CONFIG.test(file),
    patterns: [/\btest\.setTimeout\s*\(/, /\btest\.slow\s*\(/, /\b(timeout|actionTimeout|navigationTimeout|testTimeout|hookTimeout)\s*:\s*([2-9]\d{3}|\d{5,})\b/],
    fix: "Keep timeouts close to what the step really costs, so a broken test fails in about a second and is retried, instead of waiting out a long limit. If this one truly needs longer, say why: // slow: <why>.",
  },
  {
    id: "trace",
    marker: "trace:",
    applies: () => true,
    patterns: [/\b(trace|video)\s*:\s*['"](on|retain-on-failure)['"]/],
    fix: "Record traces and video only when a test is retried after failing ('on-first-retry'), so passing tests pay nothing. If every run needs one, say why: // trace: <why>.",
  },
];

/** Runs every guard over the added lines, reading each file once for the line above. */
export function checkGuards(checkout: string, cfg: Config, added: AddedLine[]): GuardFailure[] {
  const failures: GuardFailure[] = [];
  const fileLines = new Map<string, string[]>();
  const linesOf = (file: string) => {
    if (!fileLines.has(file)) fileLines.set(file, fs.readFileSync(path.join(checkout, file), "utf8").split("\n"));
    return fileLines.get(file)!;
  };
  const extendedCalls = new Map<string, RegExp | null>();
  const extendedCall = (file: string) => {
    if (!extendedCalls.has(file)) extendedCalls.set(file, extendedTestCall(linesOf(file).join("\n")));
    return extendedCalls.get(file);
  };
  for (const a of added) {
    for (const g of GUARDS) {
      if (!g.applies(a.file, cfg)) continue;
      const extra = g.id === "browser-test" ? extendedCall(a.file) : null;
      if (!g.patterns.some((p) => p.test(a.text)) && !extra?.test(a.text)) continue;
      const lines = linesOf(a.file);
      const marker = g.marker;
      if (marker && (hasReason(lines[a.line - 1] ?? a.text, marker) || hasReason(lines[a.line - 2] ?? "", marker))) continue;
      failures.push({ guard: g.id, file: a.file, line: a.line, text: a.text.trim(), fix: g.fix });
    }
  }
  return failures;
}

const hasReason = (line: string, marker: string) => new RegExp(`(//|#|/\\*|\\{/\\*)\\s*${marker}\\s*\\S`).test(line);

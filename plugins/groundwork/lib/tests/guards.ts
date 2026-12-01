// The test-cost guards: added lines that make a suite slower fail unless a reason comment says why.
import fs from "node:fs";
import path from "node:path";
import { git } from "../checkout.ts";
import type { Config } from "../types.ts";

export type GuardId = "browser-test" | "serial" | "sleep" | "trace" | "timeout";

interface Guard {
  id: GuardId;
  /** the reason comment's prefix, as in `// serial: one DB row per test` */
  marker: string;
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

/** A line added by the change: its file, its 1-based line number in the working tree, and its text. */
export interface AddedLine {
  file: string;
  line: number;
  text: string;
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

const RUNNER_CONFIG = /(^|\/)(playwright|vitest|jest)[^/]*\.config\.[cm]?[jt]s$/;

export const GUARDS: Guard[] = [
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
    if (!extendedCalls.has(file)) {
      const names = extendedTestNames(linesOf(file).join("\n"));
      extendedCalls.set(file, names.length ? new RegExp(`^\\s*(${names.join("|")})(\\.(only|fixme|fail|slow))?\\s*\\(`) : null);
    }
    return extendedCalls.get(file);
  };
  for (const a of added) {
    for (const g of GUARDS) {
      if (!g.applies(a.file, cfg)) continue;
      const extra = g.id === "browser-test" ? extendedCall(a.file) : null;
      if (!g.patterns.some((p) => p.test(a.text)) && !extra?.test(a.text)) continue;
      const lines = linesOf(a.file);
      if (hasReason(lines[a.line - 1] ?? a.text, g.marker) || hasReason(lines[a.line - 2] ?? "", g.marker)) continue;
      failures.push({ guard: g.id, file: a.file, line: a.line, text: a.text.trim(), fix: g.fix });
    }
  }
  return failures;
}

const hasReason = (line: string, marker: string) => new RegExp(`(//|#|/\\*|\\{/\\*)\\s*${marker}\\s*\\S`).test(line);

/** Lines the working tree adds over `base`, in tracked files and new untracked ones; `files` narrows them. */
export function addedLines(checkout: string, base: string, files?: string[]): AddedLine[] {
  const scope = files?.length ? ["--", ...files] : [];
  const diff = git(checkout, ["diff", "--unified=0", "--no-color", "--no-ext-diff", base, ...scope]) ?? "";
  const added = parseAddedLines(diff);
  const untracked = (git(checkout, ["ls-files", "--others", "--exclude-standard", ...scope]) ?? "").split("\n").filter(Boolean);
  for (const file of untracked) {
    const text = fs.readFileSync(path.join(checkout, file), "utf8");
    text.split("\n").forEach((t, i) => added.push({ file, line: i + 1, text: t }));
  }
  return added;
}

/** The added lines of a unified diff, numbered as in the new file. */
export function parseAddedLines(diff: string): AddedLine[] {
  const out: AddedLine[] = [];
  let file: string | null = null;
  let next = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) file = line === "+++ /dev/null" ? null : line.slice(6);
    else if (line.startsWith("@@")) next = Number(/\+(\d+)/.exec(line)?.[1] ?? 0);
    else if (line.startsWith("+") && file) out.push({ file, line: next++, text: line.slice(1) });
    else if (line.startsWith(" ")) next++;
  }
  return out;
}

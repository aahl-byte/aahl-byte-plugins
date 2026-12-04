// The testsKept step: a change may not quietly drop a test or rewrite one under its old title, since either
// loses what the test was there to check.
import fs from "node:fs";
import path from "node:path";
import { parse } from "@typescript-eslint/parser";
import type { TSESTree } from "@typescript-eslint/types";
import { git } from "../../checkout.ts";
import { blobs } from "../../diff.ts";
import type { Failure } from "../check.ts";
import { fileMatcher, testGlobs } from "../test-files.ts";
import type { ChangeStep } from "./index.ts";

/** The tag that says the change moved tests to another layer, so a test gone from here is not lost. */
export const TEST_MOVE = "test-move";
/** A test kept under its title is rewritten when at least this many of its lines changed... */
const REWRITE_MIN_LINES = 8;
/** ...and at least this share of the lines it had at the base. */
const REWRITE_MIN_SHARE = 0.5;

/** One test: its file, its title under its describe blocks, and its source lines. */
export interface TestCase {
  file: string;
  title: string;
  body: string[];
}

const MODIFIERS = new Set(["only", "skip", "fixme", "fail", "slow", "concurrent", "todo", "failing"]);

/** The names of a callee such as test.describe.serial, outermost first; null when any part isn't a plain name. */
function calleeNames(node: TSESTree.Node): string[] | null {
  if (node.type === "Identifier") return [node.name];
  if (node.type === "MemberExpression" && !node.computed && node.property.type === "Identifier") {
    const head = calleeNames(node.object);
    return head && [...head, node.property.name];
  }
  return null;
}

function titleOf(node: TSESTree.CallExpressionArgument | undefined): string | null {
  if (!node) return null;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (node.type === "TemplateLiteral" && node.expressions.length === 0) return node.quasis[0].value.cooked ?? null;
  return null;
}

/** Every test in `source` whose title is written out, with its describe titles; none when it doesn't parse. */
export function testCases(file: string, source: string | null): TestCase[] {
  if (source === null) return [];
  let program: TSESTree.Program;
  try {
    program = parse(source, { range: true, loc: true, jsx: !/\.[cm]?ts$/.test(file) }) as TSESTree.Program;
  } catch {
    return [];
  }
  const lines = source.split("\n");
  const cases: TestCase[] = [];
  const visit = (node: unknown, scope: string[]): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach((n) => visit(n, scope));
    const n = node as TSESTree.Node;
    if (n.type === "CallExpression") {
      const names = calleeNames(n.callee);
      const title = titleOf(n.arguments[0]);
      if (names && title !== null) {
        const [first, ...rest] = names;
        if (first === "describe" || (first === "test" && rest[0] === "describe")) {
          if (names.slice(first === "describe" ? 1 : 2).every((m) => MODIFIERS.has(m) || m === "serial" || m === "parallel")) {
            n.arguments.slice(1).forEach((a) => visit(a, [...scope, title]));
            return;
          }
        } else if ((first === "test" || first === "it") && rest.every((m) => MODIFIERS.has(m))) {
          cases.push({ file, title: [...scope, title].join(" > "), body: lines.slice(n.loc.start.line - 1, n.loc.end.line) });
          return;
        }
      }
    }
    for (const [key, value] of Object.entries(n)) if (key !== "parent" && key !== "loc" && key !== "range") visit(value, scope);
  };
  visit(program.body, []);
  return cases;
}

/** How many lines of `before` the change dropped and how many it added, by the longest run of lines both keep. */
function lineChanges(before: string[], after: string[]): { removed: number; added: number } {
  const a = before.map((l) => l.trim());
  const b = after.map((l) => l.trim());
  let prev = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const row = new Array(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) row[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], row[j - 1]);
    prev = row;
  }
  const kept = prev[b.length];
  return { removed: a.length - kept, added: b.length - kept };
}

/** A test at the base the change removed, or rewrote under the same title. */
export interface LostTest {
  file: string;
  title: string;
  how: "removed" | "rewritten";
}

/**
 * The base's tests the change lost. A test is kept under its title in its own file, or under its last title anywhere,
 * for a test moved between files. One whose title is gone is renamed when its file gained a newly titled test to
 * pair it with, and removed otherwise. One kept under its title is rewritten when its body changed in at least
 * REWRITE_MIN_LINES lines and REWRITE_MIN_SHARE of its base lines.
 */
export function lostTests(before: TestCase[], after: TestCase[]): LostTest[] {
  const leaf = (t: TestCase) => t.title.split(" > ").pop();
  const keptFrom = (tests: TestCase[], t: TestCase) => tests.find((o) => o.file === t.file && o.title === t.title) ?? tests.find((o) => leaf(o) === leaf(t));
  // Each newly titled test can stand for one vanished title in its file: the same test, renamed.
  const renames = new Map<string, number>();
  for (const t of after) if (!keptFrom(before, t)) renames.set(t.file, (renames.get(t.file) ?? 0) + 1);
  const lost: LostTest[] = [];
  for (const old of before) {
    const now = keptFrom(after, old);
    if (!now) {
      const left = renames.get(old.file) ?? 0;
      if (left > 0) renames.set(old.file, left - 1);
      else lost.push({ file: old.file, title: old.title, how: "removed" });
      continue;
    }
    const { removed, added } = lineChanges(old.body, now.body);
    if (Math.max(removed, added) >= REWRITE_MIN_LINES && removed >= old.body.length * REWRITE_MIN_SHARE) lost.push({ file: old.file, title: old.title, how: "rewritten" });
  }
  return lost;
}

export const testsKept: ChangeStep = async ({ checkout, cfg, change, opts }) => {
  const isTest = fileMatcher(testGlobs(cfg));
  const against = opts.staged ? ["--cached"] : [change.base];
  const scope = opts.files?.length ? ["--", ...opts.files] : [];
  const deleted = (git(checkout, ["diff", "--name-only", "--diff-filter=D", "--no-renames", ...against, ...scope]) ?? "").split("\n").filter(Boolean);
  const files = [...new Set([...change.files, ...deleted])].filter(isTest);
  if (!files.length) return { skipped: "no changed test file" };
  const before = blobs(checkout, files.map((f) => `${change.base}:${f}`));
  const after = opts.staged ? blobs(checkout, files.map((f) => `:${f}`)) : files.map((f) => readIfPresent(path.join(checkout, f)));
  const lost = lostTests(
    files.flatMap((f, i) => testCases(f, before[i])),
    files.flatMap((f, i) => testCases(f, after[i])),
  );
  const moved = (opts.tags ?? []).includes(TEST_MOVE);
  const failures: Failure[] = [];
  const removed = lost.filter((l) => l.how === "removed");
  const rewritten = lost.filter((l) => l.how === "rewritten");
  if (removed.length && !moved) {
    failures.push({
      rule: "testsKept",
      file: removed[0].file,
      message: `the change removes ${removed.length === 1 ? "a test" : `${removed.length} tests`} the base had: ${removed.map((l) => `"${l.title}" (${l.file})`).join(", ")}`,
      fix: `keep each test, or for a test that moved to another layer, tag the change ${TEST_MOVE}`,
    });
  }
  if (rewritten.length) {
    failures.push({
      rule: "testsKept",
      file: rewritten[0].file,
      message: `the change rewrites ${rewritten.length === 1 ? "a test" : `${rewritten.length} tests`} under the old title: ${rewritten.map((l) => `"${l.title}" (${l.file})`).join(", ")}`,
      fix: "name a rewritten test for what it now checks, or keep the old test and add the new one beside it",
    });
  }
  return failures;
};

function readIfPresent(file: string): string | null {
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
}

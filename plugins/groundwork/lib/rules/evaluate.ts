// Runs one rule over a set of files and lines, and says where it is broken.
import fs from "node:fs";
import path from "node:path";
import { runProgram } from "../sessions.ts";
import { groundwork, tail } from "../rh.ts";
import type { AddedLine } from "../diff.ts";
import type { CommandRule, Rule } from "./registry.ts";

/**
 * What a rule reads: the files in view and the lines it may flag. `root` is where those files sit on disk; the
 * checkout runs a command rule, which is given the files under `root`. A change's scope flags only its added lines;
 * a whole-files scope (the ratchet, a fixture) flags any line.
 */
export interface Scope {
  checkout: string;
  root: string;
  files: string[];
  lines: AddedLine[];
  wholeFiles: boolean;
}

/** One place a rule is broken; `code` is the offending text the ratchet fingerprints. */
export interface Violation {
  rule: string;
  file?: string;
  line?: number;
  message: string;
  code: string;
}

const COMMAND_TIMEOUT_MS = 10 * 60_000;

export const matchesAny = (file: string, globs: string[] = []): boolean => globs.some((g) => path.matchesGlob(file, g));

/** An argv element that names a file in the repo: a relative path ending in a script extension, or holding a slash. */
const REPO_FILE = /^(?!-)(?!\/)(?=[^\s]*(\/|\.(?:[cm]?[jt]sx?|sh|py|rb)$))[^\s=]+$/;

/**
 * The repo file a command rule runs that this checkout lacks, or null. A rule's script can reach the rule store before
 * a branch holds it, as when the rule's PR merged after the branch was cut, and there the rule is not in force.
 */
export function missingScript(rule: Rule, checkout: string): string | null {
  if (rule.kind !== "command") return null;
  return rule.run.find((a) => REPO_FILE.test(a) && !fs.existsSync(path.join(checkout, a))) ?? null;
}

/** Every place `rule` is broken in `scope`. A command rule that fails without a finding is itself a violation. */
export async function violations(rule: Rule, scope: Scope): Promise<Violation[]> {
  switch (rule.kind) {
    case "added-lines":
      return scope.lines
        .filter((l) => matchesAny(l.file, rule.files) && !matchesAny(l.file, rule.exclude) && rule.match.test(l.text))
        .map((l) => ({ rule: rule.id, file: l.file, line: l.line, message: `adds: ${l.text.trim()}`, code: l.text }));
    case "unchanged":
      return scope.files
        .filter((f) => matchesAny(f, rule.paths))
        .map((f) => ({ rule: rule.id, file: f, message: `${f} differs from the base`, code: f }));
    case "paths":
      return scope.files
        .filter((f) => matchesAny(f, rule.forbid) && !matchesAny(f, rule.allow))
        .map((f) => ({ rule: rule.id, file: f, message: `${f} may not be added or changed`, code: f }));
    case "command":
      return commandViolations(rule, scope);
  }
}

/** Runs the rule's command on the files it reads and keeps the findings on lines in view. */
async function commandViolations(rule: CommandRule, scope: Scope): Promise<Violation[]> {
  const files = scope.files.filter((f) => (!rule.files || matchesAny(f, rule.files)) && !matchesAny(f, rule.exclude));
  if (!files.length) return [];
  const [program, ...args] = rule.run[0] === "groundwork" ? groundwork(...rule.run.slice(1)) : rule.run;
  const r = await runProgram(program, [...args, ...files.map((f) => path.join(scope.root, f))], { cwd: scope.checkout, timeoutMs: COMMAND_TIMEOUT_MS });
  const inView = new Set(files);
  const placeOf = (file: string, line: number) => `${file}:${line}`;
  const addedText = new Map(scope.lines.map((l) => [placeOf(l.file, l.line), l.text]));
  const found: Violation[] = [];
  const read = new Map<string, string[]>();
  /** A finding's line as the file holds it, so its fingerprint is the code, not a message many findings share. */
  const lineOnDisk = (file: string, line: number): string | undefined => {
    if (!read.has(file)) {
      const abs = path.join(scope.root, file);
      read.set(file, fs.existsSync(abs) ? fs.readFileSync(abs, "utf8").split("\n") : []);
    }
    return read.get(file)![line - 1];
  };
  for (const out of `${r.stdout}\n${r.stderr}`.split("\n")) {
    const g = rule.finding.exec(out)?.groups;
    if (!g?.file) continue;
    const file = path.relative(scope.root, path.resolve(scope.checkout, g.file));
    if (!inView.has(file)) continue;
    const line = g.line ? Number(g.line) : undefined;
    const added = line ? addedText.get(placeOf(file, line)) : undefined;
    if (!scope.wholeFiles && line && added === undefined) continue;
    const message = g.message ?? out.trim();
    const code = g.code ?? added ?? (line ? lineOnDisk(file, line) : undefined) ?? message;
    found.push({ rule: rule.id, file, ...(line ? { line } : {}), message, code });
  }
  if (!found.length && r.exit !== 0) {
    found.push({ rule: rule.id, message: `\`${rule.run.join(" ")}\` exited ${r.exit ?? "on a timeout"} with no finding it could read:\n${tail(`${r.stdout}\n${r.stderr}`, 15)}`, code: "" });
  }
  return found;
}

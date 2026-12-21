// Loads the repo's rules from the category files in the project store's rules/, each checked for the fields its kind needs.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { storePath } from "../store.ts";

/** One file a fixture writes. */
export type SampleFile = { file: string; text: string };

/**
 * A fixture: one file's text, several files a change writes together (for a rule that relates files, such as a test
 * mocking a module the same change edits), the files a change touches, or the files a change adds.
 */
export type Sample = SampleFile | { files: SampleFile[] } | { changed: string[] } | { added: string[] };

interface RuleCommon {
  id: string;
  why: string;
  layer: string;
  fix: string;
  fixtures: { fails: Sample[]; passes: Sample[] };
  /** the category file the rule came from */
  category: string;
}

/** An added line in a file matching `files` (and no `exclude`) that matches `match`. */
export type AddedLinesRule = RuleCommon & { kind: "added-lines"; files: string[]; exclude?: string[]; match: RegExp };
/** A change that touches any of `paths`. */
export type UnchangedRule = RuleCommon & { kind: "unchanged"; paths: string[] };
/** A changed file matching `forbid` and no `allow`. */
export type PathsRule = RuleCommon & { kind: "paths"; forbid: string[]; allow?: string[] };
/**
 * A line of `run`'s output matching `finding`, which names groups file, line and message, and may name code, the text
 * the ratchet fingerprints; `files` less `exclude` narrows what it is given.
 */
export type CommandRule = RuleCommon & { kind: "command"; run: string[]; finding: RegExp; files?: string[]; exclude?: string[] };

export type Rule = AddedLinesRule | UnchangedRule | PathsRule | CommandRule;
export type RuleKind = Rule["kind"];

/** The rules that loaded, and what is wrong with each entry or file that did not. */
export interface Registry {
  rules: Rule[];
  problems: string[];
}

/** The category files' folder in the project's store. */
export const rulesDir = (checkout: string): string => storePath(checkout, "rules");
/** The baselines' folder in the project's store. */
export const baselinesDir = (checkout: string): string => storePath(checkout, "baselines");

/**
 * Every rule in every category file of `dir` (the store's rules by default), in file order; an id used twice keeps
 * its first entry and is a problem.
 */
export async function loadRules(checkout: string, dir: string = rulesDir(checkout)): Promise<Registry> {
  const registry: Registry = { rules: [], problems: [] };
  if (!fs.existsSync(dir)) return registry;
  const files = fs.readdirSync(dir).filter((f) => /\.m?js$/.test(f)).sort();
  for (const file of files) {
    const category = file.replace(/\.m?js$/, "");
    let entries: unknown;
    try {
      entries = ((await import(pathToFileURL(path.join(dir, file)).href)) as { rules?: unknown }).rules;
    } catch (e) {
      registry.problems.push(`${file}: does not load: ${(e as Error).message}`);
      continue;
    }
    if (!Array.isArray(entries)) {
      registry.problems.push(`${file}: exports no \`rules\` list`);
      continue;
    }
    for (const [i, entry] of entries.entries()) {
      const where = `${file} entry ${i + 1}`;
      const missing = problemsOf(entry);
      if (missing.length) {
        registry.problems.push(`${where}${typeof entry?.id === "string" ? ` (${entry.id})` : ""}: ${missing.join("; ")}`);
        continue;
      }
      if (registry.rules.some((r) => r.id === entry.id)) {
        registry.problems.push(`${where}: id ${entry.id} is already used; ids are unique across every category`);
        continue;
      }
      registry.rules.push(withStatelessPatterns({ ...entry, category } as Rule));
    }
  }
  return registry;
}

/** A /g or /y pattern keeps state between tests and skips matches, so a rule's patterns drop those flags. */
function withStatelessPatterns(rule: Rule): Rule {
  const stateless = (re: RegExp) => new RegExp(re.source, re.flags.replace(/[gy]/g, ""));
  if (rule.kind === "added-lines") return { ...rule, match: stateless(rule.match) };
  if (rule.kind === "command") return { ...rule, finding: stateless(rule.finding) };
  return rule;
}

/** The rule with this id, or an error naming the ids there are. */
export function ruleById(registry: Registry, id: string): Rule {
  const rule = registry.rules.find((r) => r.id === id);
  if (!rule) throw new Error(`no rule ${id}; groundwork rules list shows the ${registry.rules.length} there are`);
  return rule;
}

/** What one entry lacks for its kind; empty when it is a whole rule. */
function problemsOf(e: any): string[] {
  const out: string[] = [];
  const text = (k: string) => typeof e?.[k] === "string" && e[k].trim() !== "";
  const globs = (k: string) => Array.isArray(e?.[k]) && e[k].length > 0 && e[k].every((g: unknown) => typeof g === "string");
  for (const k of ["id", "why", "layer", "fix"]) if (!text(k)) out.push(`needs ${k}`);
  const fx = e?.fixtures;
  if (!Array.isArray(fx?.fails) || !fx.fails.length || !Array.isArray(fx?.passes) || !fx.passes.length) {
    out.push("needs fixtures with at least one `fails` and one `passes` sample");
  }
  switch (e?.kind) {
    case "added-lines":
      if (!globs("files")) out.push("needs files");
      if (!(e.match instanceof RegExp)) out.push("needs match as a RegExp");
      break;
    case "unchanged":
      if (!globs("paths")) out.push("needs paths");
      break;
    case "paths":
      if (!globs("forbid")) out.push("needs forbid");
      break;
    case "command":
      if (!globs("run")) out.push("needs run as an argv array");
      if (!(e.finding instanceof RegExp)) out.push("needs finding as a RegExp with groups file, line and message");
      break;
    default:
      out.push("kind must be added-lines, unchanged, paths or command");
  }
  return out;
}

/** One line saying what enforces a rule, for the table people and agents read. */
export function enforcer(rule: Rule): string {
  switch (rule.kind) {
    case "added-lines":
      return `added lines in ${rule.files.join(", ")} matching ${rule.match}`;
    case "unchanged":
      return `${rule.paths.join(", ")} must match the base`;
    case "paths":
      return `no changed file matching ${rule.forbid.join(", ")}${rule.allow?.length ? ` except ${rule.allow.join(", ")}` : ""}`;
    case "command":
      return `\`${rule.run.join(" ")}\` findings`;
  }
}

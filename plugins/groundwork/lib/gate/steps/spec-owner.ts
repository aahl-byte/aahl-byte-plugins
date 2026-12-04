// The specOwner step: the most specific spec owning each changed file must change with it.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { repoFiles } from "../../diff.ts";
import { testGlobs } from "../test-files.ts";
import type { Config } from "../../types.ts";
import type { Failure } from "../check.ts";
import type { StepContext, StepOutcome } from "./index.ts";

const DEFAULT_SPECS = ["specs/**/*.md"];
/** Prose for agents and readers, which describes no behavior a spec owns. */
const PROSE = ["**/CLAUDE.md", "**/AGENTS.md", "**/README.md"];

/**
 * The files no spec owns: gate.specOwner.exclude, else tests, the e2e specs and prose for agents and readers, since
 * changing them alters no behavior a spec describes; and gate.specOwner.unowned beside either.
 */
export function unowned(cfg: Config): string[] {
  const base = cfg.gate?.specOwner?.exclude ?? [...testGlobs(cfg), `${(cfg.e2e?.specDir ?? "e2e").replace(/\/$/, "")}/**`, ...PROSE];
  return [...base, ...(cfg.gate?.specOwner?.unowned ?? [])];
}

/** A spec file and the globs its frontmatter `sources:` lists. */
interface Spec {
  file: string;
  sources: string[];
}

/**
 * The specs owning each of `files`: for each file a spec could own, the specs whose most specific `sources:` glob
 * matching it is the most specific of any spec's; a file no spec owns maps to none. Specs are read from the working
 * tree, or from `ref` when given. Files gate.specOwner.exclude names, and the specs themselves, are left out.
 */
export function specOwners(checkout: string, cfg: Config, files: string[], { ref }: { ref?: string } = {}): Map<string, string[]> {
  const specGlobs = cfg.gate?.specOwner?.specs ?? DEFAULT_SPECS;
  const isSpec = (f: string) => specGlobs.some((g) => path.matchesGlob(f, g));
  const exclude = unowned(cfg);
  const specs = readSpecs(checkout, isSpec, ref);
  return new Map(files.filter((f) => !isSpec(f) && !exclude.some((g) => path.matchesGlob(f, g))).map((f) => [f, mostSpecificOwners(specs, f)]));
}

/** Each spec file and its sources, from the working tree or from `ref`. */
function readSpecs(checkout: string, isSpec: (f: string) => boolean, ref?: string): Spec[] {
  if (!ref) return repoFiles(checkout).filter(isSpec).map((file) => ({ file, sources: sourcesIn(fs.readFileSync(path.join(checkout, file), "utf8")) }));
  const listed = execFileSync("git", ["ls-tree", "-r", "--name-only", ref], { cwd: checkout, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return listed
    .split("\n")
    .filter((f) => f && isSpec(f))
    .map((file) => ({ file, sources: sourcesIn(execFileSync("git", ["show", `${ref}:${file}`], { cwd: checkout, encoding: "utf8" })) }));
}

export async function specOwner({ checkout, cfg, change }: StepContext): Promise<StepOutcome> {
  const owned = specOwners(checkout, cfg, change.files);
  if (!owned.size) return { skipped: "no changed file a spec could own" };
  const changed = new Set(change.files);

  // A spec that owns several changed files fails once, naming them all.
  const unchanged = new Map<string, string[]>();
  for (const [file, owners] of owned) {
    if (!owners.length || owners.some((s) => changed.has(s))) continue;
    const key = owners.join(" or ");
    unchanged.set(key, [...(unchanged.get(key) ?? []), file]);
  }
  return [...unchanged].map(([owners, files]): Failure => ({
    rule: "specOwner",
    file: owners.split(" or ")[0],
    message: `${owners} owns ${files.join(", ")}, which changed, and the spec did not`,
    fix: `update ${owners} so it describes the code as it now is, or tag the change if it alters no behavior`,
  }));
}

const DEFAULT_MIN_NEW_WORDS = 3;
/** A path or glob, such as lib/params.ts or app/**, which names a file and says nothing about it. */
const PATH_TOKEN = /\S*\/\S*|\S+\.(?:tsx?|mjs|cjs|jsx?|sql|md|json)\b/g;

/** A spec's words after its front matter, with paths, globs, markup and punctuation dropped, counted by word. */
function bodyWords(text: string): Map<string, number> {
  const body = text.replace(/^---\n[\s\S]*?\n---(\n|$)/, "");
  const counts = new Map<string, number>();
  for (const w of body.replace(PATH_TOKEN, " ").replace(/[^\p{L}\p{N}'-]+/gu, " ").split(/\s+/)) {
    if (/\p{L}/u.test(w)) counts.set(w.toLowerCase(), (counts.get(w.toLowerCase()) ?? 0) + 1);
  }
  return counts;
}

/** How many words `after` holds beyond `before`'s, so moved or reworded-in-place words add nothing. */
function newWords(before: string, after: string): number {
  const was = bodyWords(before);
  let n = 0;
  for (const [w, count] of bodyWords(after)) n += Math.max(0, count - (was.get(w) ?? 0));
  return n;
}

/**
 * The specWords step: an owning spec that changed with its files must say something new about them, at least
 * gate.specOwner.minNewWords words besides paths and front matter. A spec that did not change is specOwner's to fail.
 */
export async function specWords({ checkout, cfg, change, opts }: StepContext): Promise<StepOutcome> {
  const min = cfg.gate?.specOwner?.minNewWords ?? DEFAULT_MIN_NEW_WORDS;
  const changed = new Set(change.files);
  const owned = [...specOwners(checkout, cfg, change.files)].filter(([, owners]) => owners.some((s) => changed.has(s)));
  if (!owned.length) return { skipped: "no changed file whose owning spec changed" };
  const at = (rev: string, file: string) => {
    try {
      return execFileSync("git", ["show", `${rev}:${file}`], { cwd: checkout, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });
    } catch {
      return "";
    }
  };
  const added = new Map<string, number>();
  const wordsAdded = (spec: string) => {
    if (!added.has(spec)) added.set(spec, newWords(at(change.base, spec), opts.staged ? at("", spec) : fs.readFileSync(path.join(checkout, spec), "utf8")));
    return added.get(spec)!;
  };
  // A spec that says too little about several changed files fails once, naming them all.
  const thin = new Map<string, string[]>();
  for (const [file, owners] of owned) {
    const edited = owners.filter((s) => changed.has(s));
    if (edited.some((s) => wordsAdded(s) >= min)) continue;
    thin.set(edited[0], [...(thin.get(edited[0]) ?? []), file]);
  }
  return [...thin].map(([spec, files]): Failure => ({
    rule: "specWords",
    file: spec,
    message: `${spec} changed but describes nothing new about ${files.join(", ")}: it adds ${wordsAdded(spec)} word${wordsAdded(spec) === 1 ? "" : "s"} besides paths, of the ${min} gate.specOwner.minNewWords asks`,
    fix: `say in ${spec} what ${files.join(", ")} now ${files.length === 1 ? "does" : "do"}, or tag the change if it alters no behavior`,
  }));
}

/** The specs whose most specific matching source glob is the most specific of any spec's; ties are all returned. */
function mostSpecificOwners(specs: Spec[], file: string): string[] {
  let best = -1;
  let owners: string[] = [];
  for (const spec of specs) {
    const scores = spec.sources.filter((g) => path.matchesGlob(file, g)).map(specificity);
    if (!scores.length) continue;
    const score = Math.max(...scores);
    if (score > best) [best, owners] = [score, [spec.file]];
    else if (score === best) owners.push(spec.file);
  }
  return owners;
}

/** How narrowly a glob names files: literal characters count, and a glob with no wildcard outranks any with one. */
function specificity(glob: string): number {
  const wildcard = glob.search(/[*?[{]/);
  if (wildcard === -1) return 1_000_000 + glob.length;
  return glob.slice(0, wildcard).length * 10 + glob.replace(/[*?[\]{}]/g, "").length;
}

/** The `sources:` list of a spec file's YAML frontmatter, as block items or a flow list; empty when it has none. */
export const sourcesOf = (file: string): string[] => sourcesIn(fs.readFileSync(file, "utf8"));

/** The `sources:` list of a spec's text. */
function sourcesIn(text: string): string[] {
  const front = /^---\n([\s\S]*?)\n---/.exec(text)?.[1];
  if (!front) return [];
  const lines = front.split("\n");
  const at = lines.findIndex((l) => /^sources:/.test(l));
  if (at === -1) return [];
  const flow = /^sources:\s*\[(.*)\]\s*$/.exec(lines[at]);
  if (flow) return flow[1].split(",").map(unquote).filter(Boolean);
  const out: string[] = [];
  for (const line of lines.slice(at + 1)) {
    const item = /^\s+-\s+(.+?)\s*$/.exec(line);
    if (!item) break;
    out.push(unquote(item[1]));
  }
  return out;
}

const unquote = (s: string) => s.trim().replace(/^["']|["']$/g, "");

// The specOwner step: the most specific spec owning each changed file must change with it.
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
 * changing them alters no behavior a spec describes.
 */
export function unowned(cfg: Config): string[] {
  return cfg.gate?.specOwner?.exclude ?? [...testGlobs(cfg), `${(cfg.e2e?.specDir ?? "e2e").replace(/\/$/, "")}/**`, ...PROSE];
}

/** A spec file and the globs its frontmatter `sources:` lists. */
interface Spec {
  file: string;
  sources: string[];
}

export async function specOwner({ checkout, cfg, change }: StepContext): Promise<StepOutcome> {
  const specGlobs = cfg.gate?.specOwner?.specs ?? DEFAULT_SPECS;
  const isSpec = (f: string) => specGlobs.some((g) => path.matchesGlob(f, g));
  const specs = repoFiles(checkout).filter(isSpec).map((file) => ({ file, sources: sourcesOf(path.join(checkout, file)) }));
  const changed = new Set(change.files);
  const exclude = unowned(cfg);
  const code = change.files.filter((f) => !isSpec(f) && !exclude.some((g) => path.matchesGlob(f, g)));
  if (!code.length) return { skipped: "no changed file a spec could own" };

  // A spec that owns several changed files fails once, naming them all.
  const unchanged = new Map<string, string[]>();
  for (const file of code) {
    const owners = mostSpecificOwners(specs, file);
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

/** The `sources:` list of a spec's YAML frontmatter, as block items or a flow list; empty when it has none. */
export function sourcesOf(file: string): string[] {
  const text = fs.readFileSync(file, "utf8");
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

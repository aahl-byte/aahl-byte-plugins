// The ratchet: a baselined rule's violations are counted by fingerprint across the repo, and a count may only fall.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { git } from "../checkout.ts";
import { linesOf, repoFiles } from "../diff.ts";
import { matchesAny, violations, type Scope, type Violation } from "./evaluate.ts";
import { baselinesDir, ruleById, type Registry, type Rule } from "./registry.ts";
import type { Config } from "../types.ts";

/** Where a fingerprint was last seen, as file:line, and how many times it occurs. */
interface Count {
  count: number;
  seen: string[];
}

/** One category's baseline file: each rule's counts by fingerprint. */
interface BaselineFile {
  version: 1;
  base: string;
  rules: Record<string, Record<string, Count>>;
}

/** A fingerprint found more times than its baseline allows; a new fingerprint has baseline 0. */
export interface Over {
  fingerprint: string;
  count: number;
  baseline: number;
  seen: string[];
}

export interface RuleStatus {
  rule: string;
  category: string;
  baseline: number;
  current: number;
  over: Over[];
}

/** Every baselined rule against its baseline; `ok` when none is over. */
export interface RatchetStatus {
  ok: boolean;
  rules: RuleStatus[];
}

/** The rule id plus a hash of the offending code with whitespace collapsed; the file and line are left out. */
export function fingerprint(v: Pick<Violation, "rule" | "code">): string {
  const code = v.code.replace(/\s+/g, " ").trim();
  return `fp:${createHash("sha256").update(`${v.rule}\0${code}`).digest("hex").slice(0, 8)}`;
}

/** Each baselined rule's current counts against its baseline. */
export async function ratchetStatus(checkout: string, cfg: Config, registry: Registry): Promise<RatchetStatus> {
  const baselines = readBaselines(checkout, cfg);
  const rules = registry.rules.filter((r) => baselines.has(r.id));
  const scope = repoScope(checkout, rules);
  const out: RuleStatus[] = [];
  for (const rule of rules) {
    const base = baselines.get(rule.id)!;
    const current = countByFingerprint(await violations(rule, scope));
    const over = [...current]
      .filter(([fp, c]) => c.count > (base[fp]?.count ?? 0))
      .map(([fp, c]) => ({ fingerprint: fp, count: c.count, baseline: base[fp]?.count ?? 0, seen: c.seen }));
    out.push({ rule: rule.id, category: rule.category, baseline: total(base), current: total(Object.fromEntries(current)), over });
  }
  return { ok: out.every((r) => r.over.length === 0), rules: out };
}

/** Lowers each baselined rule's counts to what the repo holds now; a count never rises and a gone fingerprint drops out. */
export async function lowerBaselines(checkout: string, cfg: Config, registry: Registry): Promise<RatchetStatus> {
  const baselines = readBaselines(checkout, cfg);
  const rules = registry.rules.filter((r) => baselines.has(r.id));
  const scope = repoScope(checkout, rules);
  for (const rule of rules) {
    const old = baselines.get(rule.id)!;
    const current = countByFingerprint(await violations(rule, scope));
    const lowered: Record<string, Count> = {};
    for (const [fp, was] of Object.entries(old)) {
      const now = current.get(fp);
      if (now) lowered[fp] = { count: Math.min(was.count, now.count), seen: now.seen };
    }
    writeBaseline(checkout, cfg, rule, lowered);
  }
  return ratchetStatus(checkout, cfg, registry);
}

/** Records a rule's current violations as its first baseline; refused when it has one, since a baseline only falls. */
export async function startBaseline(checkout: string, cfg: Config, registry: Registry, id: string): Promise<RuleStatus> {
  const rule = ruleById(registry, id);
  if (rule.kind === "unchanged") throw new Error(`${id} is an unchanged rule; it compares a change with its base, so there is nothing in the repo to count`);
  if (readBaselines(checkout, cfg).has(id)) throw new Error(`${id} already has a baseline; groundwork ratchet --update lowers it`);
  const current = countByFingerprint(await violations(rule, repoScope(checkout, [rule])));
  writeBaseline(checkout, cfg, rule, Object.fromEntries(current));
  return { rule: id, category: rule.category, baseline: total(Object.fromEntries(current)), current: total(Object.fromEntries(current)), over: [] };
}

/** The ids of every rule with a baseline, in any category file. */
export function baselinedIds(checkout: string, cfg: Config): Set<string> {
  return new Set(readBaselines(checkout, cfg).keys());
}

/** Every file in the repo, with the lines of those an added-lines rule reads. */
function repoScope(checkout: string, rules: Rule[]): Scope {
  const files = repoFiles(checkout);
  const globs = rules.flatMap((r) => (r.kind === "added-lines" ? r.files : []));
  const lines = files.filter((f) => matchesAny(f, globs)).flatMap((f) => linesOf(checkout, f));
  return { checkout, root: checkout, files, lines, wholeFiles: true };
}

function countByFingerprint(found: Violation[]): Map<string, Count> {
  const counts = new Map<string, Count>();
  for (const v of found) {
    const fp = fingerprint(v);
    const c = counts.get(fp) ?? { count: 0, seen: [] };
    c.count++;
    if (v.file) c.seen.push(v.line ? `${v.file}:${v.line}` : v.file);
    counts.set(fp, c);
  }
  return counts;
}

const total = (counts: Record<string, Count>): number => Object.values(counts).reduce((n, c) => n + c.count, 0);

/** Each rule's counts from every baseline file, so a rule that moved category is still found by id. */
function readBaselines(checkout: string, cfg: Config): Map<string, Record<string, Count>> {
  const dir = baselinesDir(checkout, cfg);
  const out = new Map<string, Record<string, Count>>();
  if (!fs.existsSync(dir)) return out;
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")) as BaselineFile;
    for (const [id, counts] of Object.entries(parsed.rules ?? {})) if (!out.has(id)) out.set(id, counts);
  }
  return out;
}

/** Writes a rule's counts into its category's baseline file and drops it from any other. */
function writeBaseline(checkout: string, cfg: Config, rule: Rule, counts: Record<string, Count>): void {
  const dir = baselinesDir(checkout, cfg);
  fs.mkdirSync(dir, { recursive: true });
  const base = git(checkout, ["rev-parse", "--short", "HEAD"]) ?? "worktree";
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".json") && f !== `${rule.category}.json`)) {
    const other = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")) as BaselineFile;
    if (!(rule.id in (other.rules ?? {}))) continue;
    delete other.rules[rule.id];
    fs.writeFileSync(path.join(dir, file), `${JSON.stringify(other, null, 2)}\n`);
  }
  const own = path.join(dir, `${rule.category}.json`);
  const file: BaselineFile = fs.existsSync(own) ? JSON.parse(fs.readFileSync(own, "utf8")) : { version: 1, base, rules: {} };
  file.base = base;
  file.rules[rule.id] = counts;
  fs.writeFileSync(own, `${JSON.stringify(file, null, 2)}\n`);
}

/** The status as people read it: one line per rule, then each fingerprint over its baseline. */
export function describeRatchet(s: RatchetStatus): string {
  if (!s.rules.length) return "ratchet: no rule has a baseline";
  return s.rules
    .flatMap((r) => [
      `${r.rule}: ${r.current} now, baseline ${r.baseline}${r.over.length ? `, ${r.over.length} fingerprint(s) over` : ""}`,
      ...r.over.map((o) => `  ${o.fingerprint} ${o.count} > ${o.baseline} at ${o.seen.join(", ")}`),
    ])
    .join("\n");
}

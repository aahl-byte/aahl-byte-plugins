// The ratchet: a baselined rule's violations are counted by fingerprint across the repo, and a count may only fall.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { git } from "../checkout.ts";
import { linesOf, repoFiles } from "../diff.ts";
import { matchesAny, violations, type Scope, type Violation, missingScript } from "./evaluate.ts";
import { baselinesDir, ruleById, type Registry, type Rule } from "./registry.ts";
import { storePath } from "../store.ts";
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

/**
 * A fingerprint found more times than allowed: the larger of its baseline and its count at the branch's merge base.
 * A new fingerprint has both at 0.
 */
export interface Over {
  fingerprint: string;
  count: number;
  baseline: number;
  atBase: number;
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

/**
 * Each baselined rule's current counts against what it may hold. With `base`, the branch's merge base, a fingerprint
 * may also hold as many as it had there, so a baseline lowered on another branch since this one started never fails it.
 */
export async function ratchetStatus(checkout: string, cfg: Config, registry: Registry, base?: string): Promise<RatchetStatus> {
  const baselines = readBaselines(checkout, cfg);
  // A command rule whose script this checkout lacks is not in force here, so nothing of it is counted.
  const rules = registry.rules.filter((r) => baselines.has(r.id) && !missingScript(r, checkout));
  const scope = repoScope(checkout, rules);
  const atBase = base ? await countsAt(checkout, base, rules) : new Map<string, Record<string, number>>();
  const out: RuleStatus[] = [];
  for (const rule of rules) {
    const baseline = baselines.get(rule.id)!;
    const then = atBase.get(rule.id) ?? {};
    const current = countByFingerprint(await violations(rule, scope));
    const over = [...current]
      .map(([fp, c]) => ({ fingerprint: fp, count: c.count, baseline: baseline[fp]?.count ?? 0, atBase: then[fp] ?? 0, seen: c.seen }))
      .filter((o) => o.count > Math.max(o.baseline, o.atBase));
    out.push({ rule: rule.id, category: rule.category, baseline: total(baseline), current: total(Object.fromEntries(current)), over });
  }
  return { ok: out.every((r) => r.over.length === 0), rules: out };
}

/**
 * Each rule's counts by fingerprint in the tree of commit `sha`, read from the store's cache when this version of the
 * rule was counted there before; the tree is unpacked to a scratch folder only for rules not cached yet.
 */
async function countsAt(checkout: string, sha: string, rules: Rule[]): Promise<Map<string, Record<string, number>>> {
  const commit = git(checkout, ["rev-parse", "--verify", "--quiet", `${sha}^{commit}`]);
  if (!commit) throw new Error(`${sha} is not a commit in ${checkout}`);
  const file = storePath(checkout, "cache", "ratchet", `${commit}.json`);
  const cached: Record<string, Record<string, number>> = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  const missing = rules.filter((r) => !(ruleKey(r) in cached));
  if (missing.length) {
    const tree = unpackTree(checkout, commit);
    try {
      const files = (git(checkout, ["ls-tree", "-r", "--name-only", commit]) ?? "").split("\n").filter(Boolean);
      const globs = missing.flatMap((r) => (r.kind === "added-lines" ? r.files : []));
      const lines = files.filter((f) => matchesAny(f, globs)).flatMap((f) => linesOf(tree, f));
      const scope: Scope = { checkout, root: tree, files, lines, wholeFiles: true };
      for (const rule of missing) {
        const counts = countByFingerprint(await violations(rule, scope));
        cached[ruleKey(rule)] = Object.fromEntries([...counts].map(([fp, c]) => [fp, c.count]));
      }
    } finally {
      fs.rmSync(tree, { recursive: true, force: true });
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(cached));
  }
  return new Map(rules.map((r) => [r.id, cached[ruleKey(r)]]));
}

/** A rule's id plus a hash of everything it checks, so editing a rule counts it afresh. */
function ruleKey(rule: Rule): string {
  const body = JSON.stringify(rule, (_k, v) => (v instanceof RegExp ? v.toString() : v));
  return `${rule.id}@${createHash("sha256").update(body).digest("hex").slice(0, 12)}`;
}

/** The commit's files in a scratch folder. */
function unpackTree(checkout: string, commit: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "groundwork-ratchet-"));
  const archive = execFileSync("git", ["archive", "--format=tar", commit], { cwd: checkout, maxBuffer: 1024 * 1024 * 1024 });
  execFileSync("tar", ["-x", "-C", dir], { input: archive });
  return dir;
}

/** Lowers each baselined rule's counts to what the repo holds now; a count never rises and a gone fingerprint drops out. */
export async function lowerBaselines(checkout: string, cfg: Config, registry: Registry): Promise<RatchetStatus> {
  const baselines = readBaselines(checkout, cfg);
  // A rule not in force here counts nothing, which would empty its baseline, so it keeps the one it has.
  const rules = registry.rules.filter((r) => baselines.has(r.id) && !missingScript(r, checkout));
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
  const missing = missingScript(rule, checkout);
  if (missing) throw new Error(`${id} runs ${missing}, which this checkout lacks; start its baseline in a checkout that holds it`);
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
  const dir = baselinesDir(checkout);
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
  const dir = baselinesDir(checkout);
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
      ...r.over.map((o) => `  ${o.fingerprint} ${o.count} > ${Math.max(o.baseline, o.atBase)} at ${o.seen.join(", ")}`),
    ])
    .join("\n");
}

// groundwork rules and groundwork ratchet: the rules beside their enforcers, their proofs, and the baselines.
import path from "node:path";
import { parseArgs } from "node:util";
import { checkoutRoot, git } from "../checkout.ts";
import { changeBase } from "../diff.ts";
import { baseRefOf } from "../gate/cli.ts";
import { readConfig } from "../config.ts";
import { describeProof, prove, type Proof } from "./prove.ts";
import { baselinedIds, describeRatchet, lowerBaselines, ratchetStatus, startBaseline } from "./ratchet.ts";
import { enforcer, loadRules, ruleById, type Registry } from "./registry.ts";
import { pendingDir, prState, syncHeldRules } from "./pending.ts";
import type { Config } from "../types.ts";

const RULES_HELP = `groundwork rules: the repo's rules, each beside its enforcer

  groundwork rules list [--json]              every rule by category: why, kind, enforcer, fix, and whether it has a baseline
  groundwork rules prove <id>|--all [--json]  run rules against their fixtures; exit 1 unless each violation fails and each sanctioned sample passes
  groundwork rules pending [--json]           rules tune holds until their PR merges: installs a merged PR's, drops a closed
                                              PR's, lists the rest; exit 1 when a merged PR's rules won't merge into the store

  --dir <folder>  read category files from this folder instead of the store, such as a tune worktree's staged rules

Rules live in category files in the project store's rules/ (~/.groundwork/<project>/rules/); specs/RULES.md is the contract.`;

const RATCHET_HELP = `groundwork ratchet: violations counted by fingerprint against the store's baselines/

  groundwork ratchet [--base <ref>] [--json]
                                       each baselined rule against its baseline, or its count at the merge base with
                                       <ref> (gate.base by default) when that is higher; exit 1 when a fingerprint is over
  groundwork ratchet --update          lower every baseline to what the repo holds now; a count never rises
  groundwork ratchet --start <id>      record a rule's existing violations as its first baseline; refused when it has one`;

type Ctx = { checkout: string; cfg: Config; registry: Registry; json: boolean };

export async function rulesCommand(argv: string[]): Promise<number> {
  const [sub, ...args] = argv;
  if (!sub || sub === "--help" || sub === "-h") {
    console.log(RULES_HELP);
    return sub ? 0 : 2;
  }
  const parsed = await parse(`rules ${sub}`, args, { all: { type: "boolean" } });
  if (typeof parsed === "number") return parsed;
  const { ctx, values, rest } = parsed;
  try {
    if (sub === "list") return list(ctx);
    if (sub === "prove") return await proveRules(ctx, values.all === true ? ctx.registry.rules.map((r) => r.id) : rest);
    if (sub === "pending") return await pendingRules(ctx);
  } catch (e) {
    console.error(`groundwork rules ${sub}: ${(e as Error).message}`);
    return 1;
  }
  console.error(`groundwork rules: unknown command ${sub}\n\n${RULES_HELP}`);
  return 2;
}

/** Syncs the held rules with their PRs and prints what happened to each. */
async function pendingRules({ checkout, cfg, json }: Ctx): Promise<number> {
  const base = (cfg.worktrees?.base ?? cfg.gate?.base ?? "origin/main").replace(/^origin\//, "");
  const synced = await syncHeldRules(checkout, prState(checkout, base));
  if (json) console.log(JSON.stringify(synced, null, 2));
  else if (!synced.length) console.log("no rules held for a PR");
  else for (const s of synced) console.log(`${s.did.padEnd(9)} ${s.files.join(", ")}  ${s.pr}`);
  const conflicts = synced.filter((s) => s.did === "conflict");
  if (conflicts.length && !json) {
    console.error(`\nA merged PR's rules changed in the store since they were built and won't merge. Merge each file by hand into the store's rules/ from ${pendingDir(checkout)}/<branch>/rules/, then delete that branch's folder.`);
  }
  return conflicts.length ? 1 : 0;
}

export async function ratchetCommand(argv: string[]): Promise<number> {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(RATCHET_HELP);
    return 0;
  }
  const parsed = await parse("ratchet", argv, { update: { type: "boolean" }, start: { type: "string" }, base: { type: "string" } });
  if (typeof parsed === "number") return parsed;
  const { ctx, values } = parsed;
  const { checkout, cfg, registry, json } = ctx;
  try {
    if (typeof values.start === "string") {
      const started = await startBaseline(checkout, cfg, registry, values.start);
      console.log(json ? JSON.stringify(started, null, 2) : `${started.rule}: baseline of ${started.baseline} recorded in its category's baseline file`);
      return 0;
    }
    // With no base that resolves (a repo with no remote yet), only the baselines count.
    const mergeBase = changeBase(checkout, typeof values.base === "string" ? values.base : baseRefOf(checkout, cfg));
    const base = git(checkout, ["rev-parse", "--verify", "--quiet", `${mergeBase}^{commit}`]) ?? undefined;
    const status = values.update ? await lowerBaselines(checkout, cfg, registry) : await ratchetStatus(checkout, cfg, registry, base);
    console.log(json ? JSON.stringify(status, null, 2) : describeRatchet(status));
    return status.ok ? 0 : 1;
  } catch (e) {
    console.error(`groundwork ratchet: ${(e as Error).message}`);
    return 1;
  }
}

function list({ checkout, cfg, registry, json }: Ctx): number {
  const baselined = baselinedIds(checkout, cfg);
  const categories = [...new Set(registry.rules.map((r) => r.category))].map((category) => ({
    category,
    rules: registry.rules
      .filter((r) => r.category === category)
      .map((r) => ({ id: r.id, why: r.why, layer: r.layer, kind: r.kind, enforcer: enforcer(r), fix: r.fix, baselined: baselined.has(r.id) })),
  }));
  if (json) console.log(JSON.stringify({ categories, problems: registry.problems }, null, 2));
  else {
    for (const c of categories) {
      console.log(c.category);
      for (const r of c.rules) console.log(`  ${r.id}${r.baselined ? " (baselined)" : ""}\n    why: ${r.why}\n    enforcer: ${r.enforcer}\n    fix: ${r.fix}`);
    }
    if (!categories.length) console.log("no rules; add a category file to .groundwork/rules/");
  }
  for (const p of registry.problems) console.error(`problem: ${p}`);
  return registry.problems.length ? 1 : 0;
}

/** Proves each named rule; one proof prints as a single object, several as a list. */
async function proveRules({ checkout, registry, json }: Ctx, ids: string[]): Promise<number> {
  if (!ids.length) {
    console.error("groundwork rules prove: name a rule id, or pass --all");
    return 2;
  }
  const proofs: Proof[] = [];
  for (const id of ids) proofs.push(await prove(ruleById(registry, id), checkout));
  if (json) console.log(JSON.stringify(proofs.length === 1 ? proofs[0] : proofs, null, 2));
  else console.log(proofs.map(describeProof).join("\n\n"));
  return proofs.every((p) => p.ok) ? 0 : 1;
}

type Parsed = { ctx: Ctx; values: Record<string, string | boolean | undefined>; rest: string[] };

/** The parsed flags and the loaded rules, or the exit code after printing why not: 2 for bad flags, 1 for no config. */
async function parse(name: string, args: string[], extra: Record<string, { type: "boolean" | "string" }>): Promise<Parsed | number> {
  let parsed;
  try {
    parsed = parseArgs({ args, strict: true, allowPositionals: true, options: { json: { type: "boolean" }, repo: { type: "string" }, dir: { type: "string" }, ...extra } });
  } catch (e) {
    console.error(`groundwork ${name}: ${(e as Error).message}`);
    return 2;
  }
  const { values, positionals } = parsed;
  try {
    const checkout = checkoutRoot(typeof values.repo === "string" ? values.repo : process.cwd());
    const cfg = readConfig(checkout);
    return { ctx: { checkout, cfg, registry: await loadRules(checkout, typeof values.dir === "string" ? path.resolve(values.dir) : undefined), json: values.json === true }, values, rest: positionals };
  } catch (e) {
    console.error(`groundwork ${name}: ${(e as Error).message}`);
    return 1;
  }
}

// groundwork tests: run and time the suites, report them, guard test cost, share the build, lease databases.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { parseArgs } from "node:util";
import { checkoutRoot } from "../checkout.ts";
import { readConfig } from "../config.ts";
import { ensureBuild } from "./build.ts";
import { dotenv, lease, release } from "./db.ts";
import { addedLines } from "../diff.ts";
import { checkGuards } from "./guards.ts";
import { observeGuard, observeOverBudget } from "./observe.ts";
import { describeProfile, profile } from "./profile.ts";
import { blocks, describe, latestRecords, overSoftBudget, runSuite, suiteNames, verdict } from "./suites.ts";
import { readTimeline } from "./timeline.ts";
import type { Config, SuiteName } from "../types.ts";

const HELP = `groundwork tests: every suite inside its budget, every behavior at its cheapest layer

  groundwork tests run <suite>... | --all | --pre-push [--no-observe] [--exclusive [--polite]]
                                                           run, time and record suites; exit 1 if one fails or runs over
                                                           its hard line; --no-observe records no budget observation;
                                                           --exclusive holds the heavy lock alone for every suite, for a
                                                           run whose time is compared with another's; --polite waits for a
                                                           moment nothing holds it, never holding up other work
  groundwork tests report [--json]                         each suite's latest run against its budget; runs nothing
  groundwork tests profile [<suite>...] [--run <dir>] [--json]
                                                           where a run's time went, from its timeline; the latest run by default
  groundwork tests check [--files <f,...>] [--base <ref>] [--json]
                                                           the test-cost guards on the change's added lines
  groundwork tests build                                   link the build for this source fingerprint, building it once
  groundwork tests lease db [--owner-pid <pid>] [--ttl <min>] [--tag <tag>] [--setup <dir>] [--json]
                                                           a database clone from the pool, as env lines; held until
                                                           released, the owner exits, or the ttl runs out
  groundwork tests lease db [--ttl <min>] [--tag <tag>] [--setup <dir>] -- <command>...
                                                           run the command with a clone's env and its url in
                                                           GROUNDWORK_DB_URL, release it after,
                                                           and exit with the command's code
  groundwork tests release db <identity>                   give a clone back
  groundwork tests optimize <suite> [--backlog <file>] [--max-changes <n>] [--max-hours <h>] [--branch <name>]
                                                           make the suite faster on a test-only branch, each change proven,
                                                           measured and audited; exit 3 when nothing was worth doing

Suites, budgets, the build and the pool are configured under "tests" in .groundwork/config.jsonc.
specs/TESTS.md is the contract.`;

type Ctx = { checkout: string; cfg: Config; values: Record<string, string | boolean | undefined>; rest: string[]; command: string[] };

export async function testsCommand(argv: string[]): Promise<number> {
  const [sub, ...all] = argv;
  if (sub === "optimize") {
    const [{ harnessCli }, { harness }] = await Promise.all([import("../harness/cli.ts"), import("../../rh/optimize.rh.ts")]);
    return harnessCli(harness, all);
  }
  // Everything after `--` is a command to run, never groundwork's own arguments.
  const dash = all.indexOf("--");
  const args = dash === -1 ? all : all.slice(0, dash);
  const command = dash === -1 ? [] : all.slice(dash + 1);
  if (!sub || sub === "--help" || sub === "-h") {
    console.log(HELP);
    return sub ? 0 : 2;
  }
  let ctx: Ctx;
  try {
    const { values, positionals } = parseArgs({
      args,
      strict: true,
      allowPositionals: true,
      options: {
        all: { type: "boolean" },
        "pre-push": { type: "boolean" },
        "no-observe": { type: "boolean" },
        exclusive: { type: "boolean" },
        polite: { type: "boolean" },
        json: { type: "boolean" },
        files: { type: "string" },
        base: { type: "string" },
        "owner-pid": { type: "string" },
        ttl: { type: "string" },
        tag: { type: "string" },
        setup: { type: "string" },
        repo: { type: "string" },
        run: { type: "string" },
      },
    });
    const checkout = checkoutRoot(typeof values.repo === "string" ? values.repo : process.cwd());
    ctx = { checkout, cfg: readConfig(checkout), values, rest: positionals, command };
  } catch (e) {
    console.error(`groundwork tests ${sub}: ${(e as Error).message}`);
    return 2;
  }
  try {
    if (sub === "run") return await run(ctx);
    if (sub === "report") return report(ctx);
    if (sub === "profile") return profileRuns(ctx);
    if (sub === "check") return check(ctx);
    if (sub === "build") return build(ctx);
    if (sub === "lease" && ctx.rest[0] === "db") return leaseDb(ctx);
    if (sub === "release" && ctx.rest[0] === "db") return releaseDb(ctx);
  } catch (e) {
    console.error(`groundwork tests ${sub}: ${(e as Error).message}`);
    return 1;
  }
  console.error(`groundwork tests: unknown command ${[sub, ...ctx.rest].join(" ")}\n\n${HELP}`);
  return 2;
}

/** Runs every named suite, even after one fails, so each gets a record. */
async function run({ checkout, cfg, values, rest }: Ctx): Promise<number> {
  const configured = suiteNames(cfg);
  const prePush = (cfg.gate?.prePush ?? []).filter((s): s is SuiteName => (configured as string[]).includes(s));
  const suites = values.all ? configured : values["pre-push"] ? prePush : (rest as SuiteName[]);
  const unknown = suites.filter((s) => !configured.includes(s));
  if (unknown.length) {
    console.error(`groundwork tests run: no tests.suites entry for ${unknown.join(", ")}; configured: ${configured.join(", ") || "none"}`);
    return 2;
  }
  if (!suites.length) {
    console.error("groundwork tests run: name a suite, or pass --all or --pre-push");
    return 2;
  }
  let exit = 0;
  for (const suite of suites) {
    const record = await runSuite(checkout, cfg, suite, undefined, "stdout", { exclusive: values.exclusive === true, polite: values.polite === true });
    console.error(describe(record));
    // A run made to measure something, such as the optimizer's, records no budget observation.
    if (!values["no-observe"]) {
      if (verdict(record) === "over-hard-budget") observeOverBudget(checkout, record, "hard");
      else if (overSoftBudget(record)) observeOverBudget(checkout, record, "soft");
    }
    if (blocks(record)) exit = 1;
  }
  return exit;
}

function report({ checkout, cfg, values }: Ctx): number {
  const latest = latestRecords(checkout, cfg);
  if (values.json) console.log(JSON.stringify(latest, null, 2));
  else for (const suite of suiteNames(cfg)) console.log(latest[suite] ? describe(latest[suite]) : `${suite}: no run recorded; groundwork tests run ${suite}`);
  return Object.values(latest).some(blocks) ? 1 : 0;
}

/** Profiles the named run, or each named suite's latest run (every suite's when none is named). */
function profileRuns({ checkout, cfg, values, rest }: Ctx): number {
  const runs: [suite: string, dir: string][] = [];
  if (typeof values.run === "string") runs.push([path.basename(values.run).replace(/-\d{4}-.*$/, ""), path.resolve(values.run)]);
  else {
    const latest = latestRecords(checkout, cfg);
    const suites = rest.length ? (rest as SuiteName[]) : suiteNames(cfg);
    for (const suite of suites) {
      const r = latest[suite];
      if (!r?.runDir) {
        console.error(`${suite}: no profiled run recorded; groundwork tests run ${suite}`);
        continue;
      }
      runs.push([suite, r.runDir]);
    }
  }
  const out = runs.map(([suite, dir]) => ({ suite, dir, profile: profile(readTimeline(path.join(dir, "timeline.jsonl"))) }));
  if (values.json) console.log(JSON.stringify(out, null, 2));
  else console.log(out.map((o) => `${describeProfile(o.suite, o.profile)}\n  timeline: ${path.join(o.dir, "timeline.jsonl")}`).join("\n\n"));
  return runs.length ? 0 : 1;
}

function check({ checkout, cfg, values }: Ctx): number {
  const base = (values.base as string | undefined) ?? cfg.gate?.base ?? cfg.worktrees?.base ?? "origin/main";
  const files = typeof values.files === "string" ? values.files.split(",").filter(Boolean) : undefined;
  const failures = checkGuards(checkout, cfg, addedLines(checkout, base, files));
  if (!values["no-observe"]) for (const f of failures) observeGuard(checkout, f, new Date());
  if (values.json) console.log(JSON.stringify({ ok: failures.length === 0, base, failures }, null, 2));
  else for (const f of failures) console.log(`${f.file}:${f.line}  ${f.guard}  ${f.text}\n  fix: ${f.fix}`);
  return failures.length ? 1 : 0;
}

function build({ checkout, cfg }: Ctx): number {
  if (!cfg.tests?.build) throw new Error("tests.build is not configured");
  const r = ensureBuild(checkout, cfg.tests.build, (l) => console.error(l));
  console.log(r.dir);
  return 0;
}

/**
 * Leases a clone and prints its env; given a command, owns the clone itself, runs the command with that env, and
 * releases the clone whatever the command did. Were this process killed first, the pool takes the clone back.
 */
function leaseDb({ checkout, cfg, values, command }: Ctx): number {
  if (!cfg.tests?.db) throw new Error("tests.db is not configured");
  if (command.length && values["owner-pid"] !== undefined) throw new Error("a lease that runs a command owns its clone itself; drop --owner-pid");
  const owner = command.length ? process.pid : typeof values["owner-pid"] === "string" ? Number(values["owner-pid"]) : process.ppid;
  const str = (k: string) => (typeof values[k] === "string" ? (values[k] as string) : undefined);
  const ttl = str("ttl");
  if (ttl !== undefined && !(Number(ttl) > 0)) throw new Error(`--ttl takes minutes, not ${ttl}`);
  const setup = str("setup");
  const l = lease(checkout, cfg.tests.db, owner, { ttl: ttl ? Number(ttl) : undefined, tag: str("tag"), setup: setup ? path.resolve(setup) : undefined });
  if (!command.length) {
    console.log(values.json ? JSON.stringify(l, null, 2) : dotenv(l));
    return 0;
  }
  try {
    const ran = spawnSync(command[0], command.slice(1), { stdio: "inherit", env: { ...process.env, ...l.env, ...(l.url ? { GROUNDWORK_DB_URL: l.url } : {}) } });
    if (ran.error) throw new Error(`${command[0]} could not start: ${ran.error.message}`);
    return ran.status ?? 1;
  } finally {
    release(checkout, cfg.tests.db, l.identity);
  }
}

function releaseDb({ checkout, cfg, rest }: Ctx): number {
  if (!cfg.tests?.db) throw new Error("tests.db is not configured");
  const identity = rest[1];
  if (!identity) throw new Error("name the identity to release: groundwork tests release db <identity>");
  return release(checkout, cfg.tests.db, identity);
}

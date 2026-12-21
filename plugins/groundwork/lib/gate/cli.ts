// groundwork check: the gate on a change, for people, the Stop hooks, git hooks and runner harnesses.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { HEAVY, heldHere, runLocked } from "../lock.ts";
import { checkoutRoot, git } from "../checkout.ts";
import { readConfig } from "../config.ts";
import { hasConfig } from "../store.ts";
import { changeBase, readChange } from "../diff.ts";
import { fill, gateEnv, groundwork, tail } from "../rh.ts";
import { roleWrites } from "../roles.ts";
import { runProgram } from "../sessions.ts";
import { defaultSteps, describeCheck, runCheck, type CheckReport } from "./check.ts";
import { observeFailures } from "./observe.ts";
import type { Config, GateStep } from "../types.ts";

const HELP = `groundwork check: the gate every change passes

  groundwork check [--files <f,...>] [--base <ref>] [--steps <s,...>] [--json] [--no-reuse]
      gate.steps on the working tree's change against the merge base with --base (gate.base by default)
  groundwork check --red-base <ref>  redGreen's tests are those changed since <ref>, and each must fail on <ref> itself,
      such as the head QA rejected for a rework, in place of the merge base
  groundwork check --tags <t,...>  the change's kind, such as refactor; gate.exempt names the steps each tag skips
  groundwork check --staged       gate.preCommit (rules by default) on what is staged
  groundwork check --pre-push     gate.prePush on the branch's whole change
  groundwork check --hook         the Stop and SubagentStop hook: reads the hook's JSON on stdin and blocks the
                                  stop while the gate fails, up to gate.hookBlocks times (3 by default)

Steps: rules, ratchet, testCost, typecheck, lint, test, testRelated, build, e2e, doors, redGreen, relatedTest,
callers, specOwner, specWords, testsKept, testDb, testTime, sections.
sections runs in every check of a repo whose config has a sections part, whatever steps are named (groundwork sections --help).
Every failure names its fix and is appended to .groundwork/observations/gate.jsonl. A step that passed on the same
tree, base, config and rules before passes again without running, shown as cached; --no-reuse runs every step.
--json prints the report (examples/output/check.json); its version field rises only when a field changes meaning.
Exit 0 pass, 1 fail, 2 bad arguments.`;

const STEPS: GateStep[] = ["rules", "ratchet", "testCost", "typecheck", "lint", "test", "testRelated", "build", "e2e", "doors", "redGreen", "relatedTest", "callers", "specOwner", "specWords", "testsKept", "testDb", "testTime", "sections"];
const DEFAULT_HOOK_BLOCKS = 3;

export async function checkCommand(argv: string[]): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      strict: true,
      options: {
        files: { type: "string" },
        base: { type: "string" },
        "red-base": { type: "string" },
        steps: { type: "string" },
        tags: { type: "string" },
        staged: { type: "boolean" },
        "pre-push": { type: "boolean" },
        hook: { type: "boolean" },
        json: { type: "boolean" },
        "no-reuse": { type: "boolean" },
        repo: { type: "string" },
        help: { type: "boolean", short: "h" },
      },
    }));
  } catch (e) {
    console.error(`groundwork check: ${(e as Error).message}`);
    return 2;
  }
  if (values.help) {
    console.log(HELP);
    return 0;
  }
  if (values.hook) return (await import("../hooks.ts")).hookCommand(["stop"]);
  // The pre-push gate runs the heavy suites, so the whole gate waits its turn behind other repos' heavy work.
  if (values["pre-push"] && !heldHere(HEAVY)) return await runLocked(HEAVY, groundwork("check", ...argv));

  const checkout = checkoutRoot(values.repo ?? process.cwd());
  let cfg: Config;
  try {
    cfg = readConfig(checkout);
  } catch (e) {
    console.error(`groundwork check: ${(e as Error).message}`);
    return 1;
  }
  const steps = values.steps ? values.steps.split(",").filter(Boolean) : values.staged ? (cfg.gate?.preCommit ?? ["rules"]) : values["pre-push"] ? (cfg.gate?.prePush ?? defaultSteps(cfg)) : defaultSteps(cfg);
  const unknown = steps.filter((s) => !(STEPS as string[]).includes(s));
  if (unknown.length) {
    console.error(`groundwork check: unknown step ${unknown.join(", ")}; steps are ${STEPS.join(", ")}`);
    return 2;
  }
  const baseRef = values.base ?? baseRefOf(checkout, cfg);
  const report = await runCheck(checkout, cfg, {
    base: changeBase(checkout, baseRef),
    baseRef,
    steps: steps as GateStep[],
    files: values.files?.split(",").filter(Boolean),
    staged: values.staged,
    tags: values.tags?.split(",").filter(Boolean),
    output: values.json ? "stderr" : "stdout",
    reuse: !values["no-reuse"],
    redBase: values["red-base"],
  });
  observeFailures(checkout, report, new Date());
  console.log(values.json ? JSON.stringify(report, null, 2) : describeCheck(report));
  return report.ok ? 0 : 1;
}

/** The ref a change is measured from: gate.base, worktrees.base, origin's default branch, or HEAD. */
export function baseRefOf(checkout: string, cfg: Config): string {
  return cfg.gate?.base ?? cfg.worktrees?.base ?? git(checkout, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]) ?? "HEAD";
}

/** What a Stop hook prints: a block decision on stdout, a note for the person on stderr. */
export interface HookReply {
  stdout?: string;
  stderr?: string;
}

/**
 * The Stop and SubagentStop hook. It blocks while the gate fails on a change, and lets the session stop after
 * gate.hookBlocks blocks so it can report what is still failing; hookBlocks 0 turns it off. It runs gate.hookSteps, or
 * gate.steps when that is unset. A repo without a gate section is never gated, and
 * neither is a checkout with no change, nor a session whose agent-tools `role` cannot change files, since a reader
 * could fix nothing it was blocked on.
 */
export async function stopHook(input: { cwd?: string; session_id?: string }, role: string | undefined = process.env.AGENT_TOOLS_ROLE): Promise<HookReply> {
  if (role && !roleWrites(role)) return {};
  const checkout = checkoutRoot(input.cwd ?? process.cwd());
  if (!hasConfig(checkout)) return {};
  const cfg = readConfig(checkout);
  if (!cfg.gate) return {};
  const limit = cfg.gate.hookBlocks ?? DEFAULT_HOOK_BLOCKS;
  if (limit === 0) return {};
  const counter = blockCounter(checkout, input.session_id ?? "session");
  const blocks = fs.existsSync(counter) ? Number(fs.readFileSync(counter, "utf8")) || 0 : 0;
  // The limit is checked before the gate runs, so a session past it stops without paying for another run.
  if (blocks >= limit) {
    fs.rmSync(counter, { force: true });
    return { stderr: `groundwork check blocked this session ${limit} times; letting it stop without running the gate again. Report what the last block said was still failing.\n` };
  }
  const baseRef = baseRefOf(checkout, cfg);
  const base = changeBase(checkout, baseRef);
  const isUnchanged = !readChange(checkout, base).files.length && !(cfg.sections && git(checkout, ["diff", "--name-only", base]));
  if (isUnchanged) {
    fs.rmSync(counter, { force: true });
    return {};
  }

  const failures = cfg.gate.run ? await repoAndLockFailures(checkout, cfg, base, baseRef) : await groundworkGateFailures(checkout, cfg, base, baseRef);
  if (!failures) {
    fs.rmSync(counter, { force: true });
    return {};
  }
  fs.mkdirSync(path.dirname(counter), { recursive: true });
  fs.writeFileSync(counter, String(blocks + 1));
  const reason = `groundwork check fails in ${checkout} (block ${blocks + 1} of ${limit}). Fix these before you finish, or, if one is outside your change, say so in your report:\n\n${failures}`;
  return { stdout: JSON.stringify({ decision: "block", reason }) };
}

/** The failures as text, or null when the gate passes. */
async function groundworkGateFailures(checkout: string, cfg: Config, base: string, baseRef: string, steps: GateStep[] = cfg.gate?.hookSteps ?? defaultSteps(cfg)): Promise<string | null> {
  const report: CheckReport = await runCheck(checkout, cfg, { base, baseRef, steps, output: "stderr" });
  observeFailures(checkout, report, new Date());
  if (report.ok) return null;
  return describeCheck({ ...report, steps: report.steps.filter((s) => !s.ok) });
}

async function repoAndLockFailures(checkout: string, cfg: Config, base: string, baseRef: string): Promise<string | null> {
  const lock = cfg.sections ? await groundworkGateFailures(checkout, cfg, base, baseRef, ["sections"]) : null;
  const repo = await repoGateFailures(checkout, cfg, baseRef);
  return [lock, repo].filter(Boolean).join("\n\n") || null;
}

/** The repo's own gate command in gate.run: its output's tail when it fails, or null when it passes. */
async function repoGateFailures(checkout: string, cfg: Config, baseRef: string): Promise<string | null> {
  const [program, ...args] = fill(cfg.gate!.run!, { base: baseRef });
  const r = await runProgram(program, args, { cwd: checkout, env: gateEnv(cfg, baseRef), timeoutMs: (cfg.gate?.timeoutMin ?? 30) * 60_000 });
  return r.exit === 0 ? null : `\`${cfg.gate!.run!.join(" ")}\` exited ${r.exit ?? "on a timeout"}:\n${tail(`${r.stdout}\n${r.stderr}`, 60)}`;
}

/** Where a session's block count lives: the checkout's git dir, so it never shows as a change. */
function blockCounter(checkout: string, session: string): string {
  const gitDir = git(checkout, ["rev-parse", "--absolute-git-dir"]) ?? path.join(checkout, ".git");
  return path.join(gitDir, "groundwork", "stop-blocks", session.replace(/[^\w.-]/g, "_"));
}

// groundwork lock: run a command holding a machine-wide named lock, or list who holds and waits for each lock.
import { spawnSync } from "node:child_process";
import { describeParty, lockStates, runLocked } from "./lock.ts";

const HELP = `groundwork lock: machine-wide locks, so heavy work from different repos takes turns

  groundwork lock <name> [--shared | --polite] [--slot <class>] [--timeout-sec <n>] [--wait-msg <text>] -- <command>...
                                     run the command holding the lock, exclusively or with --shared beside other
                                     shared holders; a busy lock prints who holds it and waits. A waiting exclusive
                                     taker goes ahead of shared takers that come after it, unless --polite: then
                                     it waits for a moment nothing holds the lock. --slot holds it shared and one
                                     of the class's slots too, locks.slots.<class> in the data root's config.jsonc
                                     (2 by default), so only that many run at once. --timeout-sec stops the
                                     command's whole process group that long after it starts and exits 124.
                                     Exits with the command's code. A process already holding enough of it runs
                                     straight through.
  groundwork lock status [--json]    each lock's holders and waiters, and how each holds it

"heavy" is taken exclusively by a full run of a suite marked heavy and by check --pre-push, and shared by every
other CPU-heavy step: check's typecheck, lint, testRelated and build, tests run of any other suite, tests build on a
miss, and agent-tools' Test, E2E, App and Capture. A browser suite run shared, and agent-tools' E2E, also hold an e2e
slot. A suite marked light (tests.suites.<suite>.light) runs a few of its files without it, and so does check's
testRelated when the unit suite is light; their full and --exclusive runs still take it.`;

export async function lockCommand(argv: string[]): Promise<number> {
  const dash = argv.indexOf("--");
  const own = dash === -1 ? argv : argv.slice(0, dash);
  const command = dash === -1 ? [] : argv.slice(dash + 1);
  try {
    // The form a process started before the readers-writer lock still spawns: it already holds the flock around this
    // process, so the command runs with the lock marked held.
    if (own[0] === "--holding") return runHeld(own[1], command);
    if (own[0] === "status") return status(own.includes("--json"));
    if (!own[0] || own[0] === "--help" || own[0] === "-h") {
      console.log(HELP);
      return own[0] ? 0 : 2;
    }
    const valued = new Map<string, string | undefined>();
    const rest: string[] = [];
    for (let i = 1; i < own.length; i++) {
      if (["--wait-msg", "--slot", "--timeout-sec"].includes(own[i])) valued.set(own[i], own[++i]);
      else if (own[i] !== "--shared" && own[i] !== "--polite") rest.push(own[i]);
    }
    const missing = [...valued].find(([, v]) => !v)?.[0];
    const timeout = valued.get("--timeout-sec");
    const timeoutSec = timeout === undefined ? undefined : Number(timeout);
    if (rest.length || missing || (timeoutSec !== undefined && !(timeoutSec > 0))) {
      console.error(`groundwork lock: unexpected ${rest.join(" ") || (missing ? `${missing} with no value` : `--timeout-sec ${timeout}`)}\n\n${HELP}`);
      return 2;
    }
    return await runLocked(own[0], command, { waitMsg: valued.get("--wait-msg"), shared: own.includes("--shared"), polite: own.includes("--polite"), slot: valued.get("--slot"), timeoutSec });
  } catch (e) {
    console.error(`groundwork lock: ${(e as Error).message}`);
    return 2;
  }
}

function runHeld(name: string, command: string[]): number {
  const held = [...(process.env.GROUNDWORK_LOCKS ?? "").split(",").filter(Boolean), name].join(",");
  const r = spawnSync(command[0], command.slice(1), { stdio: "inherit", env: { ...process.env, GROUNDWORK_LOCKS: held } });
  return r.status ?? 1;
}

function status(json: boolean): number {
  const states = lockStates();
  if (json) console.log(JSON.stringify(states, null, 2));
  else if (!states.length) console.log("no locks taken yet");
  else
    for (const s of states) {
      console.log(`${s.name}: ${s.holders.length ? `held by ${s.holders.map((h) => describeParty(h)).join("; ")}` : "free"}`);
      for (const w of s.waiters) console.log(`  waiting: ${describeParty(w)}`);
    }
  return 0;
}

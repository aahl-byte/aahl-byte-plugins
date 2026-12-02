// groundwork lock: run a command holding a machine-wide named lock, or list who holds and waits for each lock.
import { describeParty, holdAndRun, lockStates, runLocked } from "./lock.ts";

const HELP = `groundwork lock: machine-wide locks, so heavy work from different repos takes turns

  groundwork lock <name> [--wait-msg <text>] -- <command>...
                                     run the command holding the lock; a busy lock prints who holds it and waits.
                                     Exits with the command's code. A process already holding it runs straight through.
  groundwork lock status [--json]    each lock's holder and waiters

Heavy work takes "heavy": tests run for a suite marked heavy, tests build on a miss, check --pre-push, Capture.`;

export async function lockCommand(argv: string[]): Promise<number> {
  const dash = argv.indexOf("--");
  const own = dash === -1 ? argv : argv.slice(0, dash);
  const command = dash === -1 ? [] : argv.slice(dash + 1);
  try {
    if (own[0] === "--holding") return holdAndRun(own[1], own[3], command, own[4] === "--asked" ? Number(own[5]) : undefined);
    if (own[0] === "status") return status(own.includes("--json"));
    if (!own[0] || own[0] === "--help" || own[0] === "-h") {
      console.log(HELP);
      return own[0] ? 0 : 2;
    }
    const at = own.indexOf("--wait-msg");
    const waitMsg = at === -1 ? undefined : own[at + 1];
    const rest = own.filter((_, i) => i !== 0 && (at === -1 || (i !== at && i !== at + 1)));
    if (rest.length || (at !== -1 && !waitMsg)) {
      console.error(`groundwork lock: unexpected ${rest.join(" ") || "--wait-msg with no text"}\n\n${HELP}`);
      return 2;
    }
    return runLocked(own[0], command, waitMsg);
  } catch (e) {
    console.error(`groundwork lock: ${(e as Error).message}`);
    return 2;
  }
}

function status(json: boolean): number {
  const states = lockStates();
  if (json) console.log(JSON.stringify(states, null, 2));
  else if (!states.length) console.log("no locks taken yet");
  else
    for (const s of states) {
      console.log(`${s.name}: ${s.holder ? `held by ${describeParty(s.holder)}` : "free"}`);
      for (const w of s.waiters) console.log(`  waiting: ${describeParty(w)}`);
    }
  return 0;
}

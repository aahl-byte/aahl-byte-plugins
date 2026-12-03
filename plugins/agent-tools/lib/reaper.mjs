// The process groups this process starts end with it. A detached reaper holds a pipe from this process and ends every
// group still listed once the pipe closes, which covers a SIGKILL no handler sees; endWithParent ends them at once on
// the signals and stdin close a server stops for.
import { spawn } from "node:child_process";
import path from "node:path";
import { PLUGIN_ROOT } from "./plugins.mjs";

const groups = new Set();
let reaper;

function reaperInput() {
  if (!reaper) {
    reaper = spawn(process.execPath, [path.join(PLUGIN_ROOT, "bin/reaper.mjs")], { detached: true, stdio: ["pipe", "ignore", "ignore"] });
    reaper.on("error", () => {});
    reaper.stdin.on("error", () => {});
    reaper.unref();
    reaper.stdin.unref();
  }
  return reaper.stdin;
}

/** Lists the group led by `pgid` to be ended with this process. */
export function track(pgid) {
  if (!pgid) return;
  groups.add(pgid);
  reaperInput().write(`+${pgid}\n`);
}

/** Takes an ended group off the list. */
export function untrack(pgid) {
  if (!groups.delete(pgid)) return;
  reaper?.stdin.write(`-${pgid}\n`);
}

/** Sends SIGTERM to every listed group; the reaper sends SIGKILL to any still running once this process is gone. */
export function endGroups() {
  for (const g of groups) {
    try {
      process.kill(-g, "SIGTERM");
    } catch {}
  }
}

/** Exits on SIGTERM, SIGINT, SIGHUP or stdin closing, ending every listed group first. */
export function endWithParent() {
  const end = (code) => () => {
    endGroups();
    process.exit(code);
  };
  process.on("SIGTERM", end(143));
  process.on("SIGINT", end(130));
  process.on("SIGHUP", end(129));
  process.stdin.on("end", end(0));
}

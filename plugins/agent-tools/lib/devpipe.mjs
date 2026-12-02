// Finds the devpipe install a harness runs from, named by DEVPIPE_HOME.
import fs from "node:fs";
import path from "node:path";

/** DEVPIPE_HOME's tools folder; throws with the fix when it is unset or holds no devpipe. */
export function devpipeTools(env) {
  const home = env.DEVPIPE_HOME;
  if (!home) throw new Error("DEVPIPE_HOME is not set; the harness sets it to the devpipe install it runs from");
  const tools = path.join(home, "tools");
  if (!fs.existsSync(tools)) throw new Error(`DEVPIPE_HOME is ${home}, which has no tools folder`);
  return tools;
}

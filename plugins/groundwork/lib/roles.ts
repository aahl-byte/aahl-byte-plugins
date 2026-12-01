// What an agent-tools role lets a session do, read from the role's file in agent-tools.
import fs from "node:fs";
import path from "node:path";
import { agentToolsDir } from "./sessions.ts";

const EDIT_TOOLS = ["Edit", "Write", "MultiEdit", "NotebookEdit"];

/**
 * Whether a session under `role` can change files. A role whose file can't be found counts as a writer, so the gate
 * is never skipped on a guess.
 */
export function roleWrites(role: string, dir: string = agentToolsDir()): boolean {
  const file = path.join(dir, "roles", `${role}.json`);
  if (!fs.existsSync(file)) return true;
  const { builtins = [] } = JSON.parse(fs.readFileSync(file, "utf8")) as { builtins?: string[] };
  return builtins.some((t) => EDIT_TOOLS.includes(t));
}

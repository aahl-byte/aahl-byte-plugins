// Where groundwork keeps a repo's config and records outside the repo: <data root>/<project>/, shared by every
// checkout and worktree. <project> is the key of the repo's linked todo store, as devpipe uses.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mainCheckout } from "./checkout.ts";

/** ~/.groundwork, or GROUNDWORK_DATA. */
export const dataRoot = (env: NodeJS.ProcessEnv = process.env): string => env.GROUNDWORK_DATA || path.join(os.homedir(), ".groundwork");

/** The project key: the folder holding the linked todo store (~/.todo/projects/<project>/.TODO). */
export function projectKey(checkout: string): string {
  const owner = fs.existsSync(path.join(checkout, ".TODO")) ? checkout : mainCheckout(checkout);
  const link = path.join(owner, ".TODO");
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(link);
  } catch {
    throw new Error(`${link} is missing; run \`todo link\` in ${owner} so groundwork can name the project`);
  }
  if (!stat.isSymbolicLink()) throw new Error(`${link} is a folder, not a link; run \`todo link\` in ${owner} so groundwork can name the project`);
  return path.basename(path.dirname(fs.realpathSync(link)));
}

/** The project's folder in the data root. */
export const projectDir = (checkout: string, env?: NodeJS.ProcessEnv): string => path.join(dataRoot(env), projectKey(checkout));

/** A path inside the project's folder, such as storePath(checkout, "observations", "gate.jsonl"). */
export const storePath = (checkout: string, ...parts: string[]): string => path.join(projectDir(checkout), ...parts);

/** The project's config, whether or not it exists yet. */
export const configPath = (checkout: string): string => storePath(checkout, "config.jsonc");

/** Whether the checkout belongs to a project with a config; false outside git, unlinked, or before init. */
export function hasConfig(checkout: string): boolean {
  try {
    return fs.existsSync(configPath(checkout));
  } catch {
    return false;
  }
}

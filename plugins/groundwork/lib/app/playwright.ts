// Runs Microsoft's playwright-cli, the browser behind groundwork app, and reads the code it reports.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

export interface CliResult {
  exit: number;
  stdout: string;
  stderr: string;
}

/** Runs playwright-cli with these arguments; groundwork app takes it as a parameter so tests can fake the browser. */
export type PlaywrightCli = (args: string[]) => CliResult;

const BIN = createRequire(import.meta.url).resolve("@playwright/cli/playwright-cli.js");
const OUTPUT_LIMIT = 64 * 1024 * 1024;

export const playwrightCli: PlaywrightCli = (args) => {
  const r = spawnSync(process.execPath, [BIN, ...args], { encoding: "utf8", maxBuffer: OUTPUT_LIMIT });
  return { exit: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? r.error?.message ?? "" };
};

/** The Playwright code a command reports under "### Ran Playwright code", or null when it ran none. */
export function ranCode(stdout: string): string | null {
  const block = stdout.match(/^### Ran Playwright code\n```js\n([\s\S]*?)\n```/m);
  return block ? block[1] : null;
}

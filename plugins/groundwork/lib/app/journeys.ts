// Journeys: reusable `async (page, params) => {...}` Playwright scripts, written by hand or recorded from a session.
import fs from "node:fs";
import path from "node:path";
import { Refusal } from "../isolation/place.ts";
import type { Config } from "../types.ts";

export const DEFAULT_JOURNEYS = "e2e/journeys";

export const journeysDir = (checkout: string, cfg: Config): string => path.resolve(checkout, cfg.app?.journeys ?? DEFAULT_JOURNEYS);

export function listJourneys(dir: string): string[] {
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".js")).map((f) => f.slice(0, -3)).sort() : [];
}

/** A journey by name from the journeys folder, or any file by a path ending in .js; refuses one that is missing. */
export function journeyFile(dir: string, journey: string, cwd: string): string {
  const file = journey.endsWith(".js") ? path.resolve(cwd, journey) : path.join(dir, `${journey}.js`);
  if (fs.existsSync(file)) return file;
  const known = listJourneys(dir);
  throw new Refusal(`no journey at ${file}; ${known.length ? `journeys in ${dir}: ${known.join(", ")}` : `${dir} has none yet`}`);
}

/** Code for playwright-cli run-code: a function of the page that calls the journey's function with `params`. */
export function invocation(source: string, params: Record<string, string>): string {
  const fn = source.trim().replace(/;$/, "");
  return `async (page) => (${fn})(page, ${JSON.stringify(params)})\n`;
}

/** `key=value` pairs as an object; refuses a pair without `=`. */
export function parseParams(pairs: string[]): Record<string, string> {
  return Object.fromEntries(
    pairs.map((pair) => {
      const eq = pair.indexOf("=");
      if (eq < 1) throw new Refusal(`--param ${pair}: expected key=value`);
      return [pair.slice(0, eq), pair.slice(eq + 1)];
    }),
  );
}

/** Code with absolute URLs on `origin` made paths, so the journey replays against the app on any port. */
export function relativeTo(origin: string, code: string): string {
  return code.replaceAll(`${origin}/`, "/").replaceAll(`'${origin}'`, "'/'").replaceAll(`"${origin}"`, '"/"');
}

/** The source of a journey that runs `steps` in order. */
export function journeySource(steps: string[]): string {
  const body = steps.flatMap((step) => step.split("\n")).map((line) => (line ? `  ${line}` : line));
  return `async (page, params) => {\n${body.join("\n")}\n}\n`;
}

// A groundwork app session: one playwright-cli browser on the app, recorded in the project store.
import fs from "node:fs";
import path from "node:path";
import { storePath } from "../store.ts";

/** Steps recorded so far toward a journey, each the Playwright code one command ran. */
export interface Recording {
  journey: string;
  steps: string[];
}

export interface AppSession {
  name: string;
  /** the playwright-cli session; prefixed with the project because playwright-cli sessions are machine-wide */
  browser: string;
  /** the app's origin: the browser's base URL and the one origin it may reach besides any allowed */
  origin: string;
  checkout: string;
  recording?: Recording;
}

/** Folder of one session: session.json, cli.config.json, run.js, and output/ for snapshots and screenshots. */
export const sessionDir = (checkout: string, name: string): string => storePath(checkout, "app", "sessions", name);

const recordFile = (checkout: string, name: string): string => path.join(sessionDir(checkout, name), "session.json");

export function readSession(checkout: string, name: string): AppSession | null {
  const file = recordFile(checkout, name);
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as AppSession) : null;
}

export function writeSession(checkout: string, session: AppSession): void {
  fs.mkdirSync(sessionDir(checkout, session.name), { recursive: true });
  fs.writeFileSync(recordFile(checkout, session.name), JSON.stringify(session, null, 2) + "\n");
}

/** Forgets the session; its outputs stay in the folder until the next open of that name. */
export function forgetSession(checkout: string, name: string): void {
  fs.rmSync(recordFile(checkout, name), { force: true });
}

export function listSessions(checkout: string): AppSession[] {
  const dir = storePath(checkout, "app", "sessions");
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .map((name) => readSession(checkout, name))
    .filter((s): s is AppSession => s !== null);
}

/**
 * Writes the session's playwright-cli config and returns its path: bundled Chromium, the origin as base URL so
 * journeys navigate by path, network fenced to the origin and `allow`, and outputs kept in the session's folder.
 */
export function writeBrowserConfig(checkout: string, name: string, origin: string, allow: string[]): string {
  const dir = sessionDir(checkout, name);
  const file = path.join(dir, "cli.config.json");
  const config = {
    browser: { browserName: "chromium", contextOptions: { baseURL: origin } },
    network: { allowedOrigins: [origin, ...allow] },
    outputDir: path.join(dir, "output"),
  };
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(config, null, 2) + "\n");
  return file;
}

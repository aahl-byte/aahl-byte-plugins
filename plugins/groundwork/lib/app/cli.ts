// groundwork app: drive the running app in a browser as a person would, through playwright-cli sessions.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { checkoutRoot } from "../checkout.ts";
import { readConfig } from "../config.ts";
import { readLease, Refusal } from "../isolation/place.ts";
import { projectKey } from "../store.ts";
import { DEFAULT_JOURNEYS, invocation, journeyFile, journeySource, journeysDir, listJourneys, parseParams, relativeTo } from "./journeys.ts";
import { playwrightCli, ranCode, type CliResult, type PlaywrightCli } from "./playwright.ts";
import { forgetSession, listSessions, readSession, sessionDir, writeBrowserConfig, writeSession, type AppSession } from "./sessions.ts";
import type { Config } from "../types.ts";

const HELP = `groundwork app: drive the running app in a browser as a person would

  groundwork app open <session> [--port <n> | --url <origin>] [--path <path>] [--allow <origin>]... [--headed]
      a Chromium on the app, fenced to its origin and any --allow; the port defaults to this worktree's lease
  groundwork app <session> <command> [args...]
      a playwright-cli command in the session: snapshot, click <ref>, fill <ref> <text>, goto <path>,
      screenshot [--full-page], console, requests, response-body <n>, run-code, ...
      groundwork app <session> --help lists them all
  groundwork app run <session> <journey|file.js> [--param <key=value>]...
      a journey, a file holding async (page, params) => {...}, run in the session's page
  groundwork app record start <session> <journey>
      record the session's actions from its current page, as the Playwright code each one ran
  groundwork app record stop <session> [--force]
      write the recording as <journey>.js in the journeys folder, ready for groundwork app run
  groundwork app journeys                  the journeys in the journeys folder
  groundwork app list [--json]             this project's sessions
  groundwork app close <session>           close the session's browser and forget it

Journeys live in app.journeys of the config, ${DEFAULT_JOURNEYS} by default. specs/APP.md is the contract.`;

/** Commands that change the page; while recording, each one's Playwright code becomes a journey step. */
const RECORDED = new Set([
  "goto", "click", "dblclick", "fill", "type", "drag", "drop", "hover", "select", "upload", "check", "uncheck",
  "dialog-accept", "dialog-dismiss", "resize", "go-back", "go-forward", "reload", "press", "keydown", "keyup",
  "mousemove", "mousedown", "mouseup", "mousewheel", "tab-new", "tab-close", "tab-select", "run-code",
]);

/** playwright-cli commands a session refuses, with the groundwork command to use instead. */
const OUTSIDE_A_SESSION: Record<string, string> = {
  open: "groundwork app open, which fences the browser to the app",
  attach: "groundwork app open, which fences the browser to the app",
  list: "groundwork app list",
  "close-all": "groundwork app close <session>, since close-all reaches every project's browsers",
  "kill-all": "groundwork app close <session>, since kill-all reaches every project's browsers",
  install: "npm install in the groundwork plugin",
  "install-browser": "npm install in the groundwork plugin",
};

const SUBCOMMANDS = ["open", "run", "record", "journeys", "list", "close"];
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

class Usage extends Error {}

interface Ctx {
  checkout: string;
  cfg: Config;
  cwd: string;
  cli: PlaywrightCli;
}

export async function appCommand(argv: string[], cli: PlaywrightCli = playwrightCli, cwd = process.cwd()): Promise<number> {
  const [first, ...rest] = argv;
  if (!first || first === "--help" || first === "-h") {
    console.log(HELP);
    return first ? 0 : 2;
  }
  try {
    const checkout = checkoutRoot(cwd);
    const ctx: Ctx = { checkout, cfg: readConfig(checkout), cwd, cli };
    if (first === "open") return open(ctx, rest);
    if (first === "run") return run(ctx, rest);
    if (first === "record") return record(ctx, rest);
    if (first === "journeys") return journeys(ctx);
    if (first === "list") return list(ctx, rest);
    if (first === "close") return close(ctx, rest[0]);
    return act(ctx, first, rest);
  } catch (e) {
    console.error(`groundwork app: ${(e as Error).message}`);
    return e instanceof Usage || (e as { code?: string }).code?.startsWith("ERR_PARSE_ARGS") ? 2 : 1;
  }
}

function open(ctx: Ctx, argv: string[]): number {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { port: { type: "string" }, url: { type: "string" }, path: { type: "string" }, allow: { type: "string", multiple: true }, headed: { type: "boolean" } },
  });
  const name = sessionName(positionals[0]);
  if (readSession(ctx.checkout, name)?.recording) throw new Refusal(`${name} is recording; groundwork app record stop ${name} first`);
  const origin = appOrigin(ctx.checkout, values.url, values.port);
  const config = writeBrowserConfig(ctx.checkout, name, origin, (values.allow ?? []).map((a) => new URL(a).origin));
  const session: AppSession = { name, browser: `${projectKey(ctx.checkout)}.${name}`, origin, checkout: ctx.checkout };
  const start = new URL(values.path ?? "/", origin).href;
  const opened = show(ctx, name, ctx.cli([`-s=${session.browser}`, "open", `--config=${config}`, ...(values.headed ? ["--headed"] : []), start]));
  if (opened.exit !== 0) return 1;
  writeSession(ctx.checkout, session);
  return 0;
}

/** Runs one playwright-cli command in the session, and records the code it ran when the session is recording. */
function act(ctx: Ctx, name: string, argv: string[]): number {
  const session = mustSession(ctx.checkout, name);
  const [command] = argv;
  if (!command) throw new Usage(`name a command for ${name}, such as snapshot; groundwork app ${name} --help lists them`);
  if (command === "close") return close(ctx, name);
  if (OUTSIDE_A_SESSION[command]) throw new Refusal(`${command} does not run inside a session; use ${OUTSIDE_A_SESSION[command]}`);
  const result = show(ctx, name, ctx.cli([`-s=${session.browser}`, ...onTheApp(session.origin, argv)]));
  if (result.exit !== 0) return 1;
  if (session.recording && RECORDED.has(command)) {
    const code = ranCode(result.stdout);
    if (code) session.recording.steps.push(relativeTo(session.origin, code));
    else console.error(`groundwork app: ${command} reported no Playwright code, so the recording skips it`);
    writeSession(ctx.checkout, session);
  }
  return 0;
}

function run(ctx: Ctx, argv: string[]): number {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { param: { type: "string", multiple: true } } });
  const [name, journey] = positionals;
  if (!name || !journey) throw new Usage("usage: groundwork app run <session> <journey|file.js> [--param key=value]...");
  mustSession(ctx.checkout, name);
  const source = fs.readFileSync(journeyFile(journeysDir(ctx.checkout, ctx.cfg), journey, ctx.cwd), "utf8");
  const script = path.join(sessionDir(ctx.checkout, name), "run.js");
  fs.writeFileSync(script, invocation(source, parseParams(values.param ?? [])));
  return act(ctx, name, ["run-code", `--filename=${script}`]);
}

function record(ctx: Ctx, argv: string[]): number {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { force: { type: "boolean" } } });
  const [step, name, journey] = positionals;
  if (step === "start" && name && journey) return startRecording(ctx, mustSession(ctx.checkout, name), journeyName(journey));
  if (step === "stop" && name) return stopRecording(ctx, mustSession(ctx.checkout, name), values.force === true);
  throw new Usage("usage: groundwork app record start <session> <journey> | record stop <session> [--force]");
}

/** Starts the recording with a step that returns to the page the session is on now. */
function startRecording(ctx: Ctx, session: AppSession, journey: string): number {
  if (session.recording) throw new Refusal(`${session.name} is already recording ${session.recording.journey}; groundwork app record stop ${session.name} first`);
  const here = ctx.cli([`-s=${session.browser}`, "--raw", "eval", "location.pathname + location.search"]);
  if (here.exit !== 0) throw new Refusal(`could not read ${session.name}'s page: ${(here.stdout + here.stderr).trim()}`);
  const where = JSON.parse(here.stdout.trim()) as string;
  session.recording = { journey, steps: [`await page.goto(${JSON.stringify(where)});`] };
  writeSession(ctx.checkout, session);
  console.error(`groundwork app: recording ${journey} from ${where}; groundwork app record stop ${session.name} writes it`);
  return 0;
}

function stopRecording(ctx: Ctx, session: AppSession, force: boolean): number {
  if (!session.recording) throw new Refusal(`${session.name} is not recording; groundwork app record start ${session.name} <journey>`);
  const dir = journeysDir(ctx.checkout, ctx.cfg);
  const file = path.join(dir, `${session.recording.journey}.js`);
  if (fs.existsSync(file) && !force) throw new Refusal(`${file} exists; pass --force to replace it`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, journeySource(session.recording.steps));
  console.error(`groundwork app: ${session.recording.steps.length} steps; replay with groundwork app run ${session.name} ${session.recording.journey}`);
  delete session.recording;
  writeSession(ctx.checkout, session);
  console.log(file);
  return 0;
}

function journeys(ctx: Ctx): number {
  const dir = journeysDir(ctx.checkout, ctx.cfg);
  const names = listJourneys(dir);
  if (names.length) console.log(names.join("\n"));
  else console.error(`groundwork app: ${dir} has no journeys yet`);
  return 0;
}

function list(ctx: Ctx, argv: string[]): number {
  const { values } = parseArgs({ args: argv, options: { json: { type: "boolean" } } });
  const browsers = JSON.parse(ctx.cli(["--json", "list"]).stdout || "{}") as { browsers?: { name: string; status: string }[] };
  const status = new Map((browsers.browsers ?? []).map((b) => [b.name, b.status]));
  const rows = listSessions(ctx.checkout).map((s) => ({ ...s, status: status.get(s.browser) ?? "closed" }));
  if (values.json) console.log(JSON.stringify(rows, null, 2));
  else for (const r of rows) console.log(`${r.name.padEnd(20)} ${r.origin.padEnd(26)} ${r.status}${r.recording ? `, recording ${r.recording.journey}` : ""}`);
  return 0;
}

function close(ctx: Ctx, name: string | undefined): number {
  const session = mustSession(ctx.checkout, name);
  if (session.recording) throw new Refusal(`${session.name} is recording ${session.recording.journey}; groundwork app record stop ${session.name} first`);
  show(ctx, session.name, ctx.cli([`-s=${session.browser}`, "close"]));
  forgetSession(ctx.checkout, session.name);
  return 0;
}

/** The app's origin: --url, else localhost on --port, else on the port this worktree leased. */
function appOrigin(checkout: string, url: string | undefined, port: string | undefined): string {
  if (url) return new URL(url).origin;
  if (port) return `http://localhost:${Number.parseInt(port, 10)}`;
  const leased = readLease(checkout)?.port;
  if (leased) return `http://localhost:${leased}`;
  throw new Refusal(`${checkout} has no leased port; pass --port <n> or --url <origin>`);
}

function mustSession(checkout: string, name: string | undefined): AppSession {
  const session = readSession(checkout, sessionName(name));
  if (!session) throw new Refusal(`no session ${name}; groundwork app open ${name} first`);
  return session;
}

function sessionName(name: string | undefined): string {
  if (!name || !NAME.test(name)) throw new Usage(`"${name ?? ""}" is not a session name; use letters, digits, dot, dash or underscore`);
  if (SUBCOMMANDS.includes(name)) throw new Usage(`"${name}" names a groundwork app command; pick another session name`);
  return name;
}

function journeyName(name: string): string {
  if (!NAME.test(name)) throw new Usage(`"${name}" is not a journey name; use letters, digits, dot, dash or underscore`);
  return name;
}

/** The command with a path given to goto or tab-new made a URL on the app; playwright-cli would read it as a host. */
function onTheApp(origin: string, [command, target, ...rest]: string[]): string[] {
  if ((command === "goto" || command === "tab-new") && target?.startsWith("/")) return [command, new URL(target, origin).href, ...rest];
  return [command, target, ...rest].filter((a) => a !== undefined);
}

/**
 * Prints what playwright-cli printed, its output to stdout and its errors to stderr, with the paths it gives
 * relative to the working folder for files in the session's folder made absolute; passes the result on.
 */
function show(ctx: Ctx, name: string, result: CliResult): CliResult {
  const dir = sessionDir(ctx.checkout, name);
  const absolute = (text: string) => text.replaceAll(path.relative(ctx.cwd, dir), dir);
  if (result.stdout) process.stdout.write(absolute(result.stdout));
  if (result.stderr) process.stderr.write(absolute(result.stderr));
  return result;
}

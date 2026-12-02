import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { appCommand } from "../lib/app/cli.ts";
import { invocation, journeySource, relativeTo } from "../lib/app/journeys.ts";
import { ranCode, type CliResult } from "../lib/app/playwright.ts";
import { linkProject, tmpDir } from "./helpers.ts";

const ORIGIN = "http://localhost:3100";

/** What playwright-cli prints for a command that ran `code`. */
const ran = (code: string): CliResult => ({ exit: 0, stdout: `### Ran Playwright code\n\`\`\`js\n${code}\n\`\`\`\n### Page\n- Page URL: ${ORIGIN}/x\n`, stderr: "" });
const printed = (stdout: string, exit = 0): CliResult => ({ exit, stdout, stderr: "" });

/** A project with a groundwork config, and a fake playwright-cli answering by command name. */
function project(answers: Record<string, CliResult> = {}, cfg: object = {}) {
  const repo = tmpDir();
  const store = linkProject(repo, cfg);
  const calls: string[][] = [];
  const cli = (args: string[]): CliResult => {
    calls.push(args);
    const command = args.find((a) => !a.startsWith("-"));
    return answers[command ?? ""] ?? printed("");
  };
  const app = (...argv: string[]) => appCommand(argv, cli, repo);
  return { repo, store, calls, app };
}

/** Evaluates a journey or run-code source against a fake page that logs each call it receives. */
async function callWithFakePage(source: string, ...args: unknown[]): Promise<string[]> {
  const log: string[] = [];
  const call = (method: string) => (...a: unknown[]) => (log.push(`${method}(${a.map((x) => JSON.stringify(x)).join(",")})`), page);
  // No `then`, so awaiting the page or a locator resolves to it instead of calling it.
  const page: any = new Proxy({}, { get: (_, method: string) => (method === "then" ? undefined : call(method)) });
  const fn = vm.runInNewContext(`(${source.trim().replace(/;$/, "")})`);
  await fn(page, ...args);
  return log;
}

test("open fences a Chromium to the app's origin and starts it on the path", async () => {
  const { store, calls, app } = project();
  assert.equal(await app("open", "main", "--port", "3100", "--path", "/home", "--allow", "https://fonts.gstatic.com/x"), 0);

  const [open] = calls;
  const config = JSON.parse(fs.readFileSync(open.find((a) => a.startsWith("--config="))!.slice(9), "utf8"));
  assert.deepEqual(config.network.allowedOrigins, [ORIGIN, "https://fonts.gstatic.com"]);
  assert.equal(config.browser.contextOptions.baseURL, ORIGIN);
  assert.equal(config.outputDir, path.join(store, "app/sessions/main/output"));
  assert.equal(open[0], `-s=${path.basename(store)}.main`, "the browser is named for the project and the session");
  assert.equal(open.at(-1), `${ORIGIN}/home`);
});

test("open without a port refuses outside a worktree with a leased one", async () => {
  const { app, calls } = project();
  assert.equal(await app("open", "main"), 1);
  assert.equal(calls.length, 0);
});

test("a session passes commands to its own browser and refuses the ones that reach past it", async () => {
  const { app, calls } = project({ snapshot: printed("- link \"History\" [ref=e27]\n") });
  assert.equal(await app("main", "snapshot"), 1, "no session yet");
  await app("open", "main", "--port", "3100");

  assert.equal(await app("main", "snapshot"), 0);
  assert.deepEqual(calls.at(-1)!.slice(1), ["snapshot"]);
  assert.match(calls.at(-1)![0], /\.main$/);
  assert.equal(await app("main", "open", "https://example.com"), 1);
  assert.equal(await app("main", "close-all"), 1);
  assert.equal(calls.at(-1)![1], "snapshot", "refused commands never reach playwright-cli");
});

test("a recording keeps the code of each page-changing command that worked, with the origin made a path", async () => {
  const { repo, calls, app } = project({
    eval: printed('"/home"\n'),
    click: ran("await page.getByTestId('home-history').click();"),
    goto: ran(`await page.goto('${ORIGIN}/history?status=sent');`),
    fill: printed("### Error\n\"getByRole('searchbox')\" does not match any elements.\n", 1),
    snapshot: printed("- link [ref=e1]\n"),
  });
  await app("open", "main", "--port", "3100");
  assert.equal(await app("record", "start", "main", "open-history"), 0);
  await app("main", "click", "e27");
  await app("main", "snapshot");
  await app("main", "fill", "getByRole('searchbox')", "jayco");
  await app("main", "goto", "/history?status=sent");
  assert.deepEqual(calls.at(-1)!.slice(1), ["goto", `${ORIGIN}/history?status=sent`], "a path goes to the app, not to a host named history");
  assert.equal(await app("close", "main"), 1, "close refuses while recording");
  assert.equal(await app("record", "stop", "main"), 0);

  const journey = fs.readFileSync(path.join(repo, "e2e/journeys/open-history.js"), "utf8");
  assert.deepEqual(await callWithFakePage(journey, {}), [
    'goto("/home")',
    'getByTestId("home-history")',
    "click()",
    'goto("/history?status=sent")',
  ]);
  assert.equal(await app("record", "stop", "main"), 1, "nothing left to stop");
});

test("record stop keeps an existing journey unless forced", async () => {
  const { repo, app } = project({ eval: printed('"/"\n') }, { app: { journeys: "tests/journeys" } });
  fs.mkdirSync(path.join(repo, "tests/journeys"), { recursive: true });
  fs.writeFileSync(path.join(repo, "tests/journeys/login.js"), "async (page) => {}\n");
  await app("open", "main", "--port", "3100");
  await app("record", "start", "main", "login");
  assert.equal(await app("record", "stop", "main"), 1);
  assert.equal(await app("record", "stop", "main", "--force"), 0);
  assert.match(fs.readFileSync(path.join(repo, "tests/journeys/login.js"), "utf8"), /page\.goto\("\/"\)/);
});

test("run hands the session a function of the page that calls the journey with its params", async () => {
  const { repo, store, calls, app } = project({ "run-code": ran("await (async (page) => {})(page);") });
  fs.mkdirSync(path.join(repo, "e2e/journeys"), { recursive: true });
  fs.writeFileSync(path.join(repo, "e2e/journeys/open-job.js"), "async (page, params) => {\n  await page.goto(`/review/${params.id}`);\n};\n");
  await app("open", "main", "--port", "3100");

  assert.equal(await app("run", "main", "open-job", "--param", "id=42"), 0);
  const script = path.join(store, "app/sessions/main/run.js");
  assert.deepEqual(calls.at(-1)!.slice(1), ["run-code", `--filename=${script}`]);
  assert.deepEqual(await callWithFakePage(fs.readFileSync(script, "utf8")), ['goto("/review/42")']);
  assert.equal(await app("run", "main", "missing"), 1);
  assert.equal(await app("run", "main", "open-job", "--param", "id"), 1);
});

test("ranCode reads the generated code, and finds none in a read's output", () => {
  assert.equal(ranCode(ran("await page.goto('/');").stdout), "await page.goto('/');");
  assert.equal(ranCode("### Page\n- Page URL: /\n### Snapshot\n- [Snapshot](x.yml)\n"), null);
});

test("relativeTo turns the origin's URLs into paths and leaves other origins alone", () => {
  assert.equal(relativeTo(ORIGIN, `await page.goto('${ORIGIN}/a?b=1');`), "await page.goto('/a?b=1');");
  assert.equal(relativeTo(ORIGIN, `await page.goto('${ORIGIN}');`), "await page.goto('/');");
  assert.equal(relativeTo(ORIGIN, "await page.goto('https://other.test/a');"), "await page.goto('https://other.test/a');");
});

test("journeySource and invocation compose into one runnable function", async () => {
  const source = journeySource(["await page.goto(`/job/${params.id}`);"]);
  assert.deepEqual(await callWithFakePage(invocation(source, { id: "7" })), ['goto("/job/7")']);
});

test("paths playwright-cli prints into the session's folder come out absolute", async () => {
  const { repo, store, app } = project();
  const shot = path.join(store, "app/sessions/main/output/page.png");
  await app("open", "main", "--port", "3100");
  const out: string[] = [];
  const write = process.stdout.write;
  process.stdout.write = ((chunk: string) => (out.push(chunk), true)) as typeof process.stdout.write;
  try {
    await appCommand(["main", "screenshot"], () => printed(`- [Screenshot](${path.relative(repo, shot)})\n`), repo);
  } finally {
    process.stdout.write = write;
  }
  assert.equal(out.join(""), `- [Screenshot](${shot})\n`);
});

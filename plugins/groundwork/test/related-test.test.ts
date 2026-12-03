import { execFileSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { runCheck, type CheckReport } from "../lib/gate/check.ts";
import { routeMatches, routeOf } from "../lib/gate/steps/related-test.ts";
import type { Config } from "../lib/types.ts";
import { linkProject, tmpDir } from "./helpers.ts";

const git = (repo: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" }).trim();

function write(repo: string, files: Record<string, string>) {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  }
}

/** A Next.js-shaped repo on main: a page renders a card, which renders a badge; a spec drives the page. */
function nextRepo(cfg: Config): string {
  const repo = tmpDir();
  git(repo, "init", "-q", "-b", "main");
  write(repo, {
    ".gitignore": ".TODO\n",
    "tsconfig.json": '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./*"] } } }',
    "app/sr/[sr_id]/info/page.tsx": 'import { Card } from "@/components/Card";\nexport default function Page() { return <Card />; }\n',
    "components/Card.tsx": 'import { Badge } from "./Badge";\nexport function Card() { return <Badge />; }\n',
    "components/Badge.tsx": "export function Badge() { return null; }\n",
    "lib/format.ts": "export const format = (s: string) => s;\n",
    "e2e/sr-info.spec.ts": "test('info', async () => {});\n",
  });
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  linkProject(repo, cfg);
  return repo;
}

const check = (repo: string, cfg: Config) => runCheck(repo, cfg, { base: "main", baseRef: "main", steps: ["relatedTest"], output: "stderr" });
const failures = (r: CheckReport) => r.steps[0].failures ?? [];
const touch = (repo: string, file: string) => fs.appendFileSync(path.join(repo, file), "// changed\n");

test("a changed file passes when a unit test imports it within the configured depth, and fails past it", async () => {
  const cfg: Config = { gate: { relatedTest: { sources: ["components/**", "lib/**"] } } };
  const repo = nextRepo(cfg);
  write(repo, { "components/Card.test.tsx": 'import { Card } from "./Card";\n' });
  touch(repo, "components/Badge.tsx");
  assert.equal((await check(repo, cfg)).ok, true, "Card.test -> Card -> Badge is 2 imports");

  const direct: Config = { gate: { relatedTest: { ...cfg.gate!.relatedTest, depth: 1 } } };
  const [f] = failures(await check(repo, direct));
  assert.equal(f.file, "components/Badge.tsx");
  assert.match(f.message, /no test imports components\/Badge.tsx directly/);
  assert.match(f.fix, /^add components\/Badge.test.tsx that imports components\/Badge.tsx, or map \/sr\/\[sr_id\]\/info in gate.relatedTest.routes/);
});

test("a type-only import from a test covers nothing", async () => {
  const cfg: Config = { gate: { relatedTest: { sources: ["lib/**"] } } };
  const repo = nextRepo(cfg);
  write(repo, { "lib/format.test.ts": 'import type { format } from "./format";\n' });
  touch(repo, "lib/format.ts");
  const [f] = failures(await check(repo, cfg));
  assert.deepEqual([f.file, f.message, f.fix], ["lib/format.ts", "no test imports lib/format.ts within 2 imports, and no Next.js route renders it", "add lib/format.test.ts that imports lib/format.ts"]);
});

test("a file whose route maps to an existing e2e spec passes; an unmapped route or a mapping that finds no spec does not", async () => {
  const mapped: Config = { gate: { relatedTest: { sources: ["components/**"], routes: { "/sr/[sr_id]/**": ["e2e/sr-*.spec.ts"] } } } };
  const repo = nextRepo(mapped);
  touch(repo, "components/Badge.tsx");
  assert.equal((await check(repo, mapped)).ok, true, "Badge -> Card -> the /sr/[sr_id]/info page, mapped to e2e/sr-info.spec.ts");

  const unmapped: Config = { gate: { relatedTest: { sources: ["components/**"], routes: { "/ro/**": ["e2e/ro-*.spec.ts"] } } } };
  const [f] = failures(await check(repo, unmapped));
  assert.match(f.message, /none of the routes reaching it \(\/sr\/\[sr_id\]\/info\) maps to an e2e spec in gate.relatedTest.routes/);

  const empty: Config = { gate: { relatedTest: { sources: ["components/**"], routes: { "/sr/*/info": ["e2e/missing.spec.ts"] } } } };
  const [g] = failures(await check(repo, empty));
  assert.match(g.message, /its route \/sr\/\[sr_id\]\/info maps to e2e\/missing.spec.ts in gate.relatedTest.routes, which matches no spec file/);
  assert.match(g.fix, /or point gate.relatedTest.routes\["\/sr\/\*\/info"\] at the spec that covers \/sr\/\[sr_id\]\/info$/);
});

test("only changed code files the sources globs name are judged, never tests, and a change without one is skipped", async () => {
  const cfg: Config = { gate: { relatedTest: { sources: ["lib/**"] } } };
  const repo = nextRepo(cfg);
  touch(repo, "components/Badge.tsx");
  write(repo, { "lib/format.test.ts": 'import { format } from "./format";\n', "lib/notes.md": "x\n" });
  const r = await check(repo, cfg);
  assert.deepEqual([r.ok, r.steps[0].skipped], [true, "no changed source file"]);
});

test("route files map to the URL paths Next.js serves", () => {
  assert.equal(routeOf("app/page.tsx"), "/");
  assert.equal(routeOf("app/sr/[sr_id]/layout.tsx"), "/sr/[sr_id]");
  assert.equal(routeOf("src/app/(shop)/@modal/cart/page.jsx"), "/cart");
  assert.equal(routeOf("app/api/media/route.ts"), "/api/media");
  assert.equal(routeOf("app/_lib/page.tsx"), null);
  assert.equal(routeOf("app/sr/[sr_id]/info/InfoPanel.tsx"), null);
  assert.equal(routeOf("pages/settings/index.tsx"), "/settings");
  assert.equal(routeOf("pages/_app.tsx"), "/");
});

test("route patterns match whole segments: * one, ** any number including none, and [param] literally", () => {
  assert.ok(routeMatches("/sr/[sr_id]/info", "/sr/[sr_id]/info"));
  assert.ok(routeMatches("/sr/[sr_id]/info", "/sr/*/info"));
  assert.ok(routeMatches("/sr/[sr_id]", "/sr/[sr_id]/**"));
  assert.ok(routeMatches("/dashboard/v3/parts", "/dashboard/v3/**"));
  assert.ok(routeMatches("/", "/**"));
  assert.ok(routeMatches("/part-request/otc", "/part-request/o*"));
  assert.ok(!routeMatches("/sr/[sr_id]/info", "/sr/*"));
  assert.ok(!routeMatches("/sr/[sr_id]/info", "/sr/[id]/info"));
});

test("no runtime test is asked for a runner's config or a module of types alone; a module with one value still needs one", async () => {
  const repo = nextRepo({});
  write(repo, {
    "jest.config.ts": "export default { testMatch: ['**/*.test.ts'] };\n",
    "lib/types/attention.ts": 'import type { Row } from "../row";\nexport interface Attention { id: string }\nexport type Level = "low" | "high";\nexport type { Row };\n',
  });
  const r = await check(repo, {});
  assert.deepEqual([r.ok, r.steps[0].skipped], [true, "no runtime test proves jest.config.ts, lib/types/attention.ts: runner configs and type-only modules are proven by running the tests and by typecheck"]);

  write(repo, { "lib/types/attention.ts": 'export interface Attention { id: string }\nexport const LEVELS = ["low", "high"];\n' });
  assert.deepEqual(failures(await check(repo, {})).map((f) => f.file), ["lib/types/attention.ts"]);
});

test("the e2e step's specs are the nearest screens a changed file renders on, or every one with gate.e2eReach all", async () => {
  const { specsReached } = await import("../lib/gate/steps/related-test.ts");
  const { readChange } = await import("../lib/diff.ts");
  const cfg: Config = { gate: { relatedTest: { routes: { "/": ["e2e/*.spec.ts"], "/sr/**": ["e2e/sr-info.spec.ts"] } } } };
  const repo = nextRepo(cfg);
  write(repo, {
    "app/layout.tsx": 'import { Providers } from "./providers";\nexport default function Root() { return <Providers />; }\n',
    "app/providers.tsx": 'import { format } from "@/lib/format";\nexport function Providers() { return format("x"); }\n',
    "app/sr/[sr_id]/info/page.tsx": 'import { Card } from "@/components/Card";\nimport { format } from "@/lib/format";\nexport default function Page() { return <Card title={format("x")} />; }\n',
    "e2e/home.spec.ts": "test('home', async () => {});\n",
  });
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "layout");
  touch(repo, "lib/format.ts");
  const change = readChange(repo, "HEAD");
  assert.deepEqual(specsReached(repo, cfg, change), ["e2e/sr-info.spec.ts"], "the page imports it directly; the root layout only through providers");
  assert.deepEqual(specsReached(repo, { gate: { ...cfg.gate, e2eReach: "all" } }, change), ["e2e/home.spec.ts", "e2e/sr-info.spec.ts"]);
});

/** The repo with a booking API whose SQL a modal on the info page reaches through the route's URL. */
function bookingRepo(cfg: Config): string {
  const repo = nextRepo(cfg);
  write(repo, {
    "app/api/sr/[sr_id]/booking/save_booking.sql": "update booking set resource_id = $1;\n",
    "app/api/sr/[sr_id]/booking/config.ts": "export const sqlPath = 'sr/[sr_id]/booking/save_booking.sql';\n",
    "app/api/sr/[sr_id]/booking/route.ts": 'import { sqlPath } from "./config";\nexport async function PATCH() { return sqlPath; }\n',
    "components/BookingModal.tsx": "export const save = (id: string) => fetch(`/api/sr/${id}/booking`, { method: 'PATCH' });\n",
    "components/Card.tsx": 'import { Badge } from "./Badge";\nimport { save } from "./BookingModal";\nexport function Card() { return <Badge onSave={save} />; }\n',
  });
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "booking");
  return repo;
}

test("a changed SQL file is followed through the code loading it and its API route's URL to the screens that call it", async () => {
  const sources = ["app/**", "components/**"];
  const mapped: Config = { gate: { relatedTest: { sources, routes: { "/sr/[sr_id]/**": ["e2e/sr-*.spec.ts"] } } } };
  const repo = bookingRepo(mapped);
  fs.appendFileSync(path.join(repo, "app/api/sr/[sr_id]/booking/save_booking.sql"), "-- changed\n");
  assert.equal((await check(repo, mapped)).ok, true, "the SQL reaches the info page through the modal, and the page maps to a spec");

  const unmapped: Config = { gate: { relatedTest: { sources, routes: { "/ro/**": ["e2e/ro-*.spec.ts"] } } } };
  const [f] = failures(await check(repo, unmapped));
  assert.equal(f.file, "app/api/sr/[sr_id]/booking/save_booking.sql");
  assert.match(f.message, /none of the routes reaching it \(\/api\/sr\/\[sr_id\]\/booking, \/sr\/\[sr_id\]\/info\) maps to an e2e spec/);
  assert.match(f.fix, /^add app\/api\/sr\/\[sr_id\]\/booking\/config\.test\.ts that imports app\/api\/sr\/\[sr_id\]\/booking\/config\.ts, which loads it, or map/);

  const { specsReached } = await import("../lib/gate/steps/related-test.ts");
  const { readChange } = await import("../lib/diff.ts");
  assert.deepEqual(specsReached(repo, mapped, readChange(repo, "HEAD")), ["e2e/sr-info.spec.ts"], "the e2e step runs the screen's specs, past the API route, which renders nothing");
});

test("a changed SQL file no code names by its path is skipped, since nothing ties it to a test", async () => {
  const cfg: Config = { gate: { relatedTest: { sources: ["app/**"], routes: { "/ro/**": ["e2e/ro-*.spec.ts"] } } } };
  const repo = bookingRepo(cfg);
  write(repo, { "app/api/sr/queries/computed.sql": "select 1;\n" });
  const r = await check(repo, cfg);
  assert.deepEqual([r.ok, r.steps[0].skipped], [true, "no code names app/api/sr/queries/computed.sql by its path, so nothing ties it to a test"]);
});

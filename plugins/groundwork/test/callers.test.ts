import { execFileSync, spawnSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { runCheck, type CheckReport } from "../lib/gate/check.ts";
import { changedExports, exportShapes } from "../lib/gate/exports.ts";
import { groundwork } from "../lib/rh.ts";
import type { Config } from "../lib/types.ts";
import { linkProject, tmpDir } from "./helpers.ts";

const git = (repo: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" }).trim();

function write(repo: string, files: Record<string, string>) {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  }
}

const DB = `export function query(sql: string): string[] {
  return [sql];
}
export function legacy(a: number) {}
export const close = () => {};
`;

/** A repo on main whose db module has callers: A directly, B through a barrel, C by namespace, D only for close. */
function callersRepo(cfg: Config): string {
  const repo = tmpDir();
  git(repo, "init", "-q", "-b", "main");
  write(repo, {
    ".gitignore": ".TODO\n",
    "tsconfig.json": '{ "compilerOptions": { "paths": { "@/*": ["./*"] } } }',
    "lib/db.ts": DB,
    "lib/index.ts": 'export { query as run } from "./db";\n',
    "components/A.tsx": 'import { query } from "@/lib/db";\nexport const A = () => query("a");\n',
    "components/B.tsx": 'import { run } from "../lib";\nexport const B = () => run("b");\n',
    "components/C.tsx": 'import * as db from "../lib/db";\nexport const C = () => db.query("c");\n',
    "components/D.tsx": 'import { close } from "../lib/db";\nexport const D = () => close();\n',
    "components/E.tsx": 'import { legacy } from "../lib/db";\nexport const E = () => legacy(1);\n',
    "components/A.test.tsx": 'import { A } from "./A";\n',
  });
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  linkProject(repo, cfg);
  return repo;
}

const check = (repo: string, cfg: Config) => runCheck(repo, cfg, { base: "main", baseRef: "main", steps: ["callers"], output: "stderr" });
const failures = (r: CheckReport) => r.steps[0].failures ?? [];
const editDb = (repo: string, from: string, to: string) => write(repo, { "lib/db.ts": DB.replace(from, to) });

test("a change to a function's body alone triggers nothing", async () => {
  const repo = callersRepo({});
  editDb(repo, "return [sql];", "return [sql.trim()];");
  const r = await check(repo, {});
  assert.deepEqual([r.ok, r.steps[0].skipped], [true, "no exported signature changed"]);
});

test("a changed signature fails with the old and new signature and each sampled caller no test that ran imports", async () => {
  const repo = callersRepo({});
  editDb(repo, "query(sql: string)", "query(sql: string, limit?: number)");
  const [f] = failures(await check(repo, {}));
  assert.equal(f.file, "lib/db.ts");
  assert.equal(
    f.message,
    "lib/db.ts changes query(sql: string): string[] to query(sql: string, limit?: number): string[]; 2 of 3 sampled caller(s) (of 3) are in no test that ran: components/B.tsx, components/C.tsx",
  );
  assert.equal(f.fix, "add or extend a test that imports components/B.tsx and components/C.tsx, so each runs against the new signature");

  write(repo, { "components/B.test.tsx": 'import { B } from "./B";\n', "components/C.test.tsx": 'import { C } from "./C";\n' });
  assert.equal((await check(repo, {})).ok, true);
});

test("a removed export fails for the callers still importing it, a namespace import among them", async () => {
  const repo = callersRepo({});
  editDb(repo, "export function legacy(a: number) {}\n", "");
  const [f] = failures(await check(repo, {}));
  assert.match(f.message, /^lib\/db.ts removes the export legacy\(a: number\); 2 of 2 sampled caller\(s\) \(of 2\) are in no test that ran: components\/C.tsx, components\/E.tsx$/);
});

test("a file that only calls a route handler's URL is no caller of the handler's exports", async () => {
  const repo = callersRepo({});
  write(repo, {
    "app/api/ro/record/route.ts": "export async function POST(request: Request) {\n  return request;\n}\n",
    "docs/walkthrough.mjs": 'export const open = () => fetch("/api/ro/record", { method: "POST" });\n',
  });
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "route");
  write(repo, { "app/api/ro/record/route.ts": "export async function POST() {\n  return null;\n}\n" });
  const r = await check(repo, {});
  assert.deepEqual([r.ok, failures(r)], [true, []]);
});

test("the sample takes gate.callers.sample callers, the same ones on every run", async () => {
  const cfg: Config = { gate: { callers: { sample: 1 } } };
  const repo = callersRepo(cfg);
  fs.rmSync(path.join(repo, "components/A.test.tsx"));
  editDb(repo, "(sql: string)", "(sql: number)");
  const [first] = failures(await check(repo, cfg));
  const [again] = failures(await check(repo, cfg));
  assert.match(first.message, /; 1 of 1 sampled caller\(s\) \(of 3\) are in no test that ran: components\/[ABC].tsx$/);
  assert.equal(again.message, first.message);
});

test("check --steps relatedTest,callers judges a change from the command line", () => {
  const cfg: Config = { gate: { relatedTest: { sources: ["lib/**", "components/**"] } } };
  const repo = callersRepo(cfg);
  editDb(repo, "query(sql: string)", "query(sql: string, limit?: number)");
  const [node, cli] = groundwork();
  const r = spawnSync(node, [cli, "check", "--base", "main", "--steps", "relatedTest,callers", "--json"], { cwd: repo, encoding: "utf8" });
  const report = JSON.parse(r.stdout) as CheckReport;
  assert.equal(r.status, 1);
  assert.deepEqual(
    report.steps.map((s) => [s.step, s.ok, s.failures?.map((f) => f.file)]),
    [
      ["relatedTest", true, undefined],
      ["callers", false, ["lib/db.ts"]],
    ],
  );
});

const shapes = (source: string, file = "m.ts") => exportShapes(source, file)!;
const changes = (before: string, after: string, file = "m.ts") => changedExports(shapes(before, file), shapes(after, file));

test("signatures compare parameters' optionality, types and rest, the return type and type parameters, never names or spacing", () => {
  const base = "export function f<T>(a: string, b?: { x: number; y: T }, ...rest: T[]): Promise<T> { return null; }";
  assert.deepEqual(changes(base, base.replace("a: string", "renamed: string").replace("{ x: number; y: T }", "{x:number, y:T,}").replace("return null", "return 1")), []);
  for (const after of [
    base.replace("b?:", "b:"),
    base.replace("a: string", "a: number"),
    base.replace("...rest: T[]", "rest: T[]"),
    base.replace("Promise<T> {", "Promise<T[]> {"),
    base.replace("<T>", "<T extends object>"),
    base.replace(", ...rest: T[]", ""),
  ]) {
    assert.equal(changes(base, after).length, 1, after);
  }
  assert.deepEqual(changes("export function g(a = 1) {}", "export function g(a?: number) {}"), [{ name: "g", was: "(a?)", now: "(a?: number)" }]);
});

test("every export form is read: arrow consts, typed consts, overloads, classes, default and renamed exports", () => {
  const found = shapes(
    [
      "export const arrow = (a: number): number => a;",
      "export const typed: (a: string) => void = make();",
      "export function over(a: string): string;",
      "export function over(a: number): number;",
      "export function over(a: any) { return a; }",
      "export class Store<T> { constructor(private url: string, opts?: T) {} method(x: number) {} }",
      "function local(id: string) {}",
      "export { local as renamed };",
      "export default function (x: number) {}",
      "export type Id = string;",
      "export const value = 1;",
    ].join("\n"),
  );
  assert.deepEqual(Object.fromEntries([...found].map(([n, s]) => [n, s.signature])), {
    arrow: "(a: number): number",
    typed: "(a: string): void",
    over: "(a: string): string; (a: number): number",
    Store: "new <T>(url: string, opts?: T)",
    renamed: "(id: string)",
    default: "(x: number)",
    Id: "",
    value: "",
  });
});

test("an export moved to another module and passed on is no change here; the module defining it is judged instead", () => {
  const before = "export function f(a: string) {}\nexport function g(a: string) {}\nexport function h(a: string) {}";
  const after = 'import { f } from "./f";\nexport { f };\nexport { g } from "./g";\nexport * from "./h";';
  assert.deepEqual(changes(before, after), []);
  assert.deepEqual(changes(after, before), []);
});

test("a file that doesn't parse has no shapes, and JSX parses in .tsx and .js files", () => {
  assert.equal(exportShapes("export function (", "m.ts"), null);
  assert.ok(exportShapes("export const C = () => <div />;", "m.tsx")?.has("C"));
  assert.ok(exportShapes("export const C = () => <div />;", "m.js")?.has("C"));
});

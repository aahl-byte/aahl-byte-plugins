import { execFileSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { buildImportGraph, importersOf, importsOf, scanImports } from "../lib/gate/imports.ts";
import { tmpDir } from "./helpers.ts";

/** A git repo holding `files`, untracked, so the graph lists them as the change would. */
function repoWith(files: Record<string, string>): string {
  const repo = tmpDir();
  execFileSync("git", ["init", "-q"], { cwd: repo });
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  }
  return repo;
}

const specifiers = (text: string) => scanImports(text).map((s) => s.specifier);

test("every import form is read with the names it takes and whether it carries only types", () => {
  const found = scanImports(`
    import D, { a, b as c } from "./named";
    import * as ns from "./star";
    import type { T } from "./types";
    import { type U, type V } from "./inline-types";
    import { type W, x } from "./mixed";
    import "./side-effect";
    export { y, z as zz } from "./reexport";
    export * from "./all";
    export * as space from "./spaced";
    export type { Q } from "./type-reexport";
    const lazy = await import("./dynamic");
    const req = require("./required");
    const spread = { ...require("./spread") };
  `);
  assert.deepEqual(
    found.map((s) => [s.specifier, s.names, s.typeOnly, s.reexport]),
    [
      ["./named", ["default", "a", "b"], false, false],
      ["./star", "*", false, false],
      ["./types", ["T"], true, false],
      ["./inline-types", ["U", "V"], true, false],
      ["./mixed", ["W", "x"], false, false],
      ["./side-effect", [], false, false],
      ["./reexport", ["y", "z"], false, true],
      ["./all", "*", false, true],
      ["./spaced", "*", false, true],
      ["./type-reexport", ["Q"], true, true],
      ["./dynamic", "*", false, false],
      ["./required", "*", false, false],
      ["./spread", "*", false, false],
    ],
  );
  assert.deepEqual(found[6].exportedAs, ["y", "zz"]);
  assert.deepEqual(found[8].exportedAs, ["space"]);
});

test("imports written inside comments, strings, templates and regular expressions are not imports", () => {
  const text = `
    // import a from "./line-comment";
    /* import b from "./block-comment"; */
    const s = 'import c from "./in-string"';
    const t = \`import d from "./in-template" \${require("./in-substitution")} after\`;
    const r = /import e from "\\.\\/in-regex"/;
    const ratio = total / count; import f from "./after-division";
    obj.require("./member-call");
    const el = <p>Don't import g from "./jsx-text"</p>;
    import h from "./real";
  `;
  assert.deepEqual(specifiers(text), ["./in-substitution", "./after-division", "./real"]);
});

test("specifiers resolve through relative paths, extensions, index files, .js twins and tsconfig paths", () => {
  const repo = repoWith({
    "tsconfig.json": `{ // comments and trailing commas are fine
      "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./*"], "~lib": ["./lib/index.ts"], }, },
    }`,
    "lib/index.ts": "export const x = 1;\n",
    "lib/db.ts": "export const db = 1;\n",
    "lib/util/index.tsx": "export const u = 1;\n",
    "lib/esm.ts": "export const e = 1;\n",
    "app/page.tsx": [
      'import { db } from "@/lib/db";',
      'import { u } from "../lib/util";',
      'import { e } from "../lib/esm.js";',
      'import { x } from "~lib";',
      'import { y } from "lib/db";',
      'import React from "react";',
      'import styles from "./page.module.css";',
    ].join("\n"),
  });
  const graph = buildImportGraph(repo);
  assert.deepEqual(importsOf(graph, "app/page.tsx").map((e) => e.to), ["lib/db.ts", "lib/util/index.tsx", "lib/esm.ts", "lib/index.ts", "lib/db.ts"]);
  assert.equal(graph.edges, 5);
});

test("a config with paths and no baseUrl resolves its targets from its own folder, and extends is followed", () => {
  const repo = repoWith({
    "tsconfig.json": '{ "extends": "./config/base.json" }',
    "config/base.json": '{ "compilerOptions": { "paths": { "#src/*": ["../src/*"] } } }',
    "src/a.ts": 'import { b } from "#src/b";\n',
    "src/b.ts": "export const b = 1;\n",
  });
  assert.deepEqual(importsOf(buildImportGraph(repo), "src/a.ts").map((e) => e.to), ["src/b.ts"]);
});

test("a template import reaches every code file its static part can name, relative or through a tsconfig path", () => {
  const repo = repoWith({
    "tsconfig.json": '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./*"] } } }',
    "lib/notices/a.ts": "export default 1;\n",
    "lib/notices/deep/b.tsx": "export default 2;\n",
    "lib/notices/c.sql": "select 1;\n",
    "lib/other.ts": "export const o = 1;\n",
    "lib/registry.test.ts": [
      "const load = (file: string) => import(`./notices/${file}`);",
      "const viaAlias = (file: string) => require(`@/lib/notices/${file}`);",
      "const anything = (file: string) => import(`${file}`);",
      "const text = `import(\\`./other\\`)`;",
    ].join("\n"),
  });
  const graph = buildImportGraph(repo);
  const reached = importsOf(graph, "lib/registry.test.ts").map((e) => `${e.to} ${e.names}`);
  assert.deepEqual([...new Set(reached)].sort(), ["lib/notices/a.ts *", "lib/notices/deep/b.tsx *"]);
  assert.deepEqual(Object.keys(Object.fromEntries(importersOf(graph, "lib/notices/a.ts"))), ["lib/registry.test.ts"]);
});

test("importers are found directly and transitively, bounded by depth, with type-only imports followed only on request", () => {
  const repo = repoWith({
    "lib/db.ts": "export const db = 1;\n",
    "lib/repo.ts": 'import { db } from "./db";\n',
    "app/page.tsx": 'import { load } from "../lib/repo";\n',
    "app/page.test.tsx": 'import Page from "./page";\n',
    "lib/types.ts": 'import type { Db } from "./db";\n',
  });
  const graph = buildImportGraph(repo);
  const ofDb = (opts = {}) => Object.fromEntries(importersOf(graph, "lib/db.ts", opts));
  assert.deepEqual(ofDb(), { "lib/repo.ts": 1, "app/page.tsx": 2, "app/page.test.tsx": 3 });
  assert.deepEqual(ofDb({ depth: 2 }), { "lib/repo.ts": 1, "app/page.tsx": 2 });
  assert.deepEqual(ofDb({ depth: 1, types: true }), { "lib/repo.ts": 1, "lib/types.ts": 1 });
});

test("links reach a SQL file from the code naming its path, and an API route from the code calling its URL, followed only on request", () => {
  const repo = repoWith({
    "app/api/sr/[sr_id]/booking/save_booking.sql": "update booking set resource_id = $1;\n",
    "app/api/sr/[sr_id]/booking/config.ts": "export const sqlPath = 'sr/[sr_id]/booking/save_booking.sql';\n",
    "app/api/sr/[sr_id]/booking/route.ts": 'import { sqlPath } from "./config";\nexport async function PATCH() { return sqlPath; }\n',
    "app/api/sr/callback/route.ts": "export async function POST() {}\n",
    "app/api/sr/[sr_id]/route.ts": "export async function GET() {}\n",
    "components/BookingModal.tsx": "export const save = (id: string) => fetch(`/api/sr/${id}/booking?via=modal`, { method: 'PATCH' });\n",
    "components/Callbacks.tsx": "export const assign = () => fetch('/api/sr/callback');\n",
    "app/sr/[sr_id]/info/page.tsx": 'import { save } from "../../../../components/BookingModal";\nexport default function Page() { return save; }\n',
  });
  const graph = buildImportGraph(repo);
  const of = (file: string, opts = {}) => Object.fromEntries(importersOf(graph, file, opts));
  assert.deepEqual(of("app/api/sr/[sr_id]/booking/save_booking.sql"), {}, "a link is no import");
  assert.deepEqual(of("app/api/sr/[sr_id]/booking/save_booking.sql", { links: true }), {
    "app/api/sr/[sr_id]/booking/config.ts": 1,
    "app/api/sr/[sr_id]/booking/route.ts": 2,
    "components/BookingModal.tsx": 3,
    "app/sr/[sr_id]/info/page.tsx": 4,
  });
  assert.deepEqual(of("app/api/sr/callback/route.ts", { links: true }), { "components/Callbacks.tsx": 1 }, "a literal segment beats a dynamic one");
  assert.deepEqual(of("app/api/sr/[sr_id]/route.ts", { links: true }), {});
});

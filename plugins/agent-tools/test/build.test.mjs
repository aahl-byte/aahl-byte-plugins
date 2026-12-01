import { test } from "node:test";
import assert from "node:assert/strict";
import { buildReport } from "../lib/build.mjs";

const NEXT_FAILURE = [
  "> app@0.1.0 build",
  "> next build",
  "",
  "   Creating an optimized production build ...",
  " Compiled with warnings",
  "Failed to compile.",
  "",
  "./src/app/page.tsx:12:7",
  "Type error: Property 'x' does not exist on type 'Y'.",
  "  10 | export default function Page() {",
  "  11 |   const y = load();",
  "> 12 |   y.x;",
  "     |     ^",
  "  13 | }",
  "  14 | ",
  "  15 | ",
  "Next.js build worker exited with code: 1",
].join("\n");

test("a failed build reports each error line with the lines that follow it, without npm's banner", () => {
  const r = buildReport("Build", { exit: 1, stdout: NEXT_FAILURE, stderr: "npm error Lifecycle script `build` failed with error:\nnpm error code 1" });
  assert.equal(r.status, "Build: failed (exit 1)");
  assert.deepEqual(r.failures, [
    ["Failed to compile.", "./src/app/page.tsx:12:7", "Type error: Property 'x' does not exist on type 'Y'.", "  10 | export default function Page() {", "  11 |   const y = load();", "> 12 |   y.x;", "     |     ^", "  13 | }", "  14 | "].join("\n"),
  ]);
  assert.deepEqual(r.lines, []);
});

test("a failed build with no error line shows the tail of its output", () => {
  const r = buildReport("Build", { exit: 2, stdout: "step 1\nstep 2", stderr: "" });
  assert.deepEqual(r.failures, []);
  assert.deepEqual(r.lines, ["step 1", "step 2"]);
});

test("a passing build is ok with its last lines", () => {
  const out = Array.from({ length: 40 }, (_, i) => `route ${i}`).join("\n");
  const r = buildReport("Build", { exit: 0, stdout: out, stderr: "" });
  assert.equal(r.status, "Build: ok");
  assert.equal(r.lines.length, 15);
  assert.equal(r.lines.at(-1), "route 39");
});

test("a build that timed out says so", () => {
  assert.equal(buildReport("Build", { exit: null, timedOut: true, stdout: "", stderr: "" }).status, "Build: timed out");
});

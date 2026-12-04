import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { checkFlags, discoveryMessage } from "../lib/doors/check.mjs";
import { DOORS_DIR, fixtureRepo } from "./doors.helpers.mjs";

const flag = (result, id) => result.flags.find((f) => f.id === id);
const pick = (authorities) => authorities.map(({ door, file, source }) => ({ door, file, source }));

test("observed authorities are the doors that use the flag's pattern, listed after the declared ones", () => {
  const result = checkFlags(fixtureRepo());
  assert.deepEqual(pick(flag(result, "raw-input").authorities), [
    { door: "NoteComposer", file: "src/components/NoteComposer.tsx", source: "declared" },
    { door: "input", file: "src/components/ui/input.tsx", source: "observed" },
    { door: "TextInput", file: "src/components/TextInput.tsx", source: "observed" },
  ]);
});

test("a declared authority that is also observed appears once, with the declared why and the observed file", () => {
  const result = checkFlags(fixtureRepo());
  assert.deepEqual(flag(result, "create-finding").authorities, [
    { door: "NewFindingForm", file: "src/components/NewFindingForm.tsx", why: "the form that creates a finding with its photos", source: "declared" },
  ]);
});

test("a declared door whose file is also observed under another name is one authority, keeping the declared why", () => {
  const repo = fixtureRepo("doors", (dir) => {
    const file = path.join(dir, "doors/flags.json");
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    data.flags[0].authorities.push({ door: "Input", file: "src/components/ui/input.tsx", why: "the styled base for every text field" });
    fs.writeFileSync(file, JSON.stringify(data));
  });
  assert.deepEqual(flag(checkFlags(repo), "raw-input").authorities, [
    { door: "NoteComposer", file: "src/components/NoteComposer.tsx", why: "a note that sends on Enter and saves itself", source: "declared" },
    { door: "Input", file: "src/components/ui/input.tsx", why: "the styled base for every text field", source: "declared" },
    { door: "TextInput", file: "src/components/TextInput.tsx", why: "standalone text, e.g. search boxes and toolbars", source: "observed" },
  ]);
});

test("each authority's purpose comes from its why: the meta export, a why comment, or its door folder", () => {
  const whys = Object.fromEntries(flag(checkFlags(fixtureRepo()), "raw-input").authorities.map((a) => [a.door, a.why]));
  assert.deepEqual(whys, {
    NoteComposer: "a note that sends on Enter and saves itself",
    input: "vendored primitives: the styled base every control builds on",
    TextInput: "standalone text, e.g. search boxes and toolbars",
  });
});

test("unsigned code using a flagged pattern is a finding; doors using it are not", () => {
  const result = checkFlags(fixtureRepo());
  const where = (id) => flag(result, id).findings.map((f) => `${f.file}:${f.line}`);
  assert.deepEqual(where("raw-input"), ["src/components/ReviewScreen.tsx:6"]);
  assert.deepEqual(where("radix"), ["src/components/ReviewScreen.tsx:1"]);
  assert.deepEqual(where("create-finding"), ["src/components/QuickAdd.tsx:4"]);
});

test("the discovery message names the spot, lists each authority with its purpose, then asks the questions", () => {
  const message = discoveryMessage(flag(checkFlags(fixtureRepo()), "raw-input"));
  assert.equal(
    message,
    [
      "✗ <input> at src/components/ReviewScreen.tsx:6 isn't signed.",
      "",
      "Components that own <input>:",
      "  NoteComposer  a note that sends on Enter and saves itself (src/components/NoteComposer.tsx)",
      "  input         vendored primitives: the styled base every control builds on (src/components/ui/input.tsx)",
      "  TextInput     standalone text, e.g. search boxes and toolbars (src/components/TextInput.tsx)",
      "",
      "Questions:",
      "  • Does this value save on its own, or with other fields?",
      "  • Is it inside a table row?",
    ].join("\n")
  );
});

test("a flag with no authority yet says so and still asks its questions", () => {
  const message = discoveryMessage(flag(checkFlags(fixtureRepo()), "radix"));
  assert.match(message, /^✗ @radix-ui\/\* at src\/components\/ReviewScreen\.tsx:1 isn't signed\.\n\nNo component owns @radix-ui\/\* yet\.\n\nQuestions:\n  • Which ui component already wraps this primitive\?$/);
});

test("endpoint flags read the e2e request log: signed senders are authorities, unsigned requests are findings", () => {
  const f = flag(checkFlags(fixtureRepo()), "post-findings");
  assert.deepEqual(pick(f.authorities), [{ door: "NewFindingForm", file: "src/components/NewFindingForm.tsx", source: "observed" }]);
  assert.deepEqual(
    f.findings.map(({ file, test, text }) => ({ file, test, text })),
    [{ file: "e2e/quick-add.spec.ts", test: "adds a finding from the toolbar", text: "POST /api/findings" }]
  );
  assert.match(discoveryMessage(f), /^✗ POST \/api\/findings from e2e\/quick-add\.spec\.ts \("adds a finding from the toolbar"\) isn't signed\./);
});

test("a hand-written signature and a door name signed in two files are forged", () => {
  const forged = checkFlags(fixtureRepo()).forged.map(({ file, line, reason }) => `${file}:${line ?? "-"} ${reason}`);
  assert.deepEqual(forged, [
    'src/components/Forged.tsx:- door name "TextInput" is signed in src/components/Forged.tsx and src/components/TextInput.tsx; a name belongs to one door',
    "src/components/Forged.tsx:6 a signature written by hand; only the signing helper writes data-door and X-Door",
  ]);
});

test("an invalid flag is reported and skipped; the rest still run", () => {
  const repo = fixtureRepo("doors", (dir) => {
    const file = path.join(dir, "doors/flags.json");
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    data.flags.push({ id: "broken", kind: "element", pattern: "JSXOpeningElement[", why: "x", questions: ["y?"] });
    data.flags.push({ id: "no-questions", kind: "element", pattern: "select", why: "x", questions: [] });
    fs.writeFileSync(file, JSON.stringify(data));
  });
  const result = checkFlags(repo);
  assert.equal(result.errors.length, 2);
  assert.match(result.errors.join("\n"), /broken.*not a valid selector/);
  assert.match(result.errors.join("\n"), /no-questions.*probing question/);
  assert.equal(flag(result, "raw-input").findings.length, 1);
});

test("--files limits findings to those files while authorities still come from the whole repo", () => {
  const result = checkFlags(fixtureRepo(), { files: ["src/components/QuickAdd.tsx"] });
  assert.deepEqual(flag(result, "raw-input").findings, []);
  assert.equal(flag(result, "raw-input").authorities.length, 3);
  assert.equal(flag(result, "create-finding").findings.length, 1);
});

const cli = (args) => spawnSync(process.execPath, [path.join(DOORS_DIR, "check.mjs"), ...args], { encoding: "utf8" });

test("the CLI exits 1 on findings, prints the discovery messages and writes JSON", () => {
  const repo = fixtureRepo();
  const out = path.join(repo, "out.json");
  const r = cli(["--repo", repo, "--json", out]);
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout, /✗ <input> at src\/components\/ReviewScreen\.tsx:6 isn't signed\./);
  assert.match(r.stdout, /doors: 4 findings across 4 flags, 2 forged, 1 unlisted door/);
  const json = JSON.parse(fs.readFileSync(out, "utf8"));
  assert.deepEqual(json.flags.map((f) => [f.id, f.findings.length]), [["raw-input", 1], ["radix", 1], ["create-finding", 1], ["post-findings", 1]]);
});

test("the CLI exits 0 with --report-only, and 0 with nothing to report", () => {
  assert.equal(cli(["--repo", fixtureRepo(), "--report-only"]).status, 0);
  const clean = fixtureRepo("doors", (dir) => fs.writeFileSync(path.join(dir, "doors/flags.json"), '{ "flags": [] }'));
  fs.rmSync(path.join(clean, "src/components/Forged.tsx"));
  const r = cli(["--repo", clean]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /doors: no findings \(0 flags, 4 doors\)/);
});

const PAGE = "src/app/TechTime.tsx";
const unsignedPage = 'export function TechTime() {\n  return <div><input type="checkbox" /></div>;\n}\n';
const signedPage = 'import { signOutput } from "@/lib/doors";\n\nexport function TechTime() {\n  return <div {...signOutput("TechTimeDisplayAll")}><input type="checkbox" /></div>;\n}\n';
const git = (repo, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" });

/** The doors fixture committed with `base` as the page, then the page rewritten to `head` in the working tree. */
function pageRepo(base, head, edit = () => {}) {
  const repo = fixtureRepo("doors", (dir) => {
    fs.mkdirSync(path.join(dir, "src/app"), { recursive: true });
    if (base !== null) fs.writeFileSync(path.join(dir, PAGE), base);
    edit(dir);
  });
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "base");
  fs.writeFileSync(path.join(repo, PAGE), head);
  return repo;
}

const listPage = (dir) => {
  const file = path.join(dir, "doors/config.json");
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  data.signedDoors.push({ file: PAGE, name: "TechTimeDisplayAll", why: "the display-all toggle" });
  fs.writeFileSync(file, JSON.stringify(data));
};

test("a door signed outside the door folders and not listed in signedDoors is a finding", () => {
  const repo = pageRepo(signedPage, signedPage);
  const result = checkFlags(repo, { files: [PAGE] });
  assert.deepEqual(result.unlisted, [
    { file: PAGE, line: 4, door: "TechTimeDisplayAll", reason: "door TechTimeDisplayAll in src/app/TechTime.tsx is signed outside a door folder; a door belongs in a door folder, or a person lists it in doors/config.json signedDoors" },
  ]);
  assert.equal(result.summary.unlisted, 1);
  const r = cli(["--repo", repo, "--files", PAGE]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /✗ src\/app\/TechTime\.tsx:4 door TechTimeDisplayAll in src\/app\/TechTime\.tsx is signed outside a door folder/);
});

test("a signed door listed in signedDoors, or one in a door folder, is not an unlisted door", () => {
  assert.deepEqual(checkFlags(pageRepo(signedPage, signedPage, listPage), { files: [PAGE] }).unlisted, []);
  assert.deepEqual(checkFlags(fixtureRepo(), { files: ["src/components/ui/input.tsx", "src/components/NoteComposer.tsx"] }).unlisted, []);
});

test("a file that became a door in this change keeps its flag hits as findings and is no authority", () => {
  const result = checkFlags(pageRepo(unsignedPage, signedPage), { files: [PAGE], base: "HEAD" });
  const f = flag(result, "raw-input");
  assert.deepEqual(f.findings.map(({ file, line, newDoor }) => ({ file, line, newDoor })), [{ file: PAGE, line: 4, newDoor: true }]);
  assert.ok(!f.authorities.some((a) => a.file === PAGE));
  assert.match(discoveryMessage(f), /✗ <input> at src\/app\/TechTime\.tsx:4 isn't signed: this file became a door in this change\./);
});

test("a new file that signs is a new door too", () => {
  const result = checkFlags(pageRepo(null, signedPage), { files: [PAGE], base: "HEAD" });
  assert.deepEqual(flag(result, "raw-input").findings.map((f) => f.file), [PAGE]);
});

test("a door that already signed at the base, or one a person listed, stays an authority when the change edits it", () => {
  const listed = checkFlags(pageRepo(unsignedPage, signedPage, listPage), { files: [PAGE], base: "HEAD" });
  assert.deepEqual(flag(listed, "raw-input").findings, []);
  assert.ok(flag(listed, "raw-input").authorities.some((a) => a.file === PAGE));
  const edited = pageRepo(signedPage.replace("TechTime()", "TechTimeOld()"), signedPage, listPage);
  assert.deepEqual(flag(checkFlags(edited, { files: [PAGE], base: "HEAD" }), "raw-input").findings, []);
});

test("the CLI's --base turns a new door's flag hits into findings", () => {
  const repo = pageRepo(unsignedPage, signedPage, listPage);
  const r = cli(["--repo", repo, "--files", PAGE, "--base", "HEAD"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const fresh = pageRepo(unsignedPage, signedPage);
  const r2 = cli(["--repo", fresh, "--files", PAGE, "--base", "HEAD"]);
  assert.equal(r2.status, 1);
  assert.match(r2.stdout, /this file became a door in this change/);
});

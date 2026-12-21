import { execFileSync, spawnSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { changeBase, readChange } from "../lib/diff.ts";
import { runCheck, type CheckOptions } from "../lib/gate/check.ts";
import { stopHook } from "../lib/gate/cli.ts";
import { sectionsAgainst } from "../lib/gate/steps/sections.ts";
import { lockedSections } from "../lib/sections/locked.ts";
import { sameText, sectionsOf } from "../lib/sections/parse.ts";
import { askAbout, propose as proposeDraft, proposeRemoval, submitReview, viewSections, type SectionView } from "../lib/sections/review.ts";
import { readRecords } from "../lib/sections/store.ts";
import type { SectionRecord } from "../lib/sections/types.ts";
import type { Config } from "../lib/types.ts";
import { PLUGIN, linkProject, tmpDir } from "./helpers.ts";

const ESCALATE = "Claims > Escalate a claim";
const DENY = "Claims > Deny a claim";
const TITLE_UNCHANGED = "unchanged: Claims (description)";

const scenario = (title: string, ...steps: string[]) => `  Scenario: ${title}\n${steps.map((s) => `    ${s}\n`).join("")}`;
const feature = (...scenarios: string[]) => `Feature: Claims\n  Source: lib/claims/**\n\n${scenarios.join("\n")}`;
const escalate = (then = "Then claim:roof has status:escalated") => scenario("Escalate a claim", "When agent:rita escalates claim:roof", then);
const deny = (then = "Then claim:roof is closed") => scenario("Deny a claim", "When agent:rita denies claim:roof", then);

const git = (repo: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" });

function write(repo: string, rel: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
  fs.writeFileSync(path.join(repo, rel), text);
}

const LOCKED: Config = { gate: { base: "main" }, sections: {} };

function lockedRepo(files: Record<string, string> = {}, cfg: Config = LOCKED): string {
  const repo = tmpDir();
  git(repo, "init", "-q", "-b", "main");
  for (const [file, text] of Object.entries({ ".gitignore": ".TODO\n", "specs/claims.feature": feature(), ...files })) write(repo, file, text);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  git(repo, "checkout", "-q", "-b", "work");
  linkProject(repo, cfg);
  return repo;
}

function groundwork(repo: string, args: string[], input = "", role = ""): { status: number | null; out: string } {
  const run = spawnSync(process.execPath, [path.join(PLUGIN, "bin/groundwork.mjs"), ...args], { cwd: repo, encoding: "utf8", input, env: { ...process.env, AGENT_TOOLS_ROLE: role } });
  return { status: run.status, out: run.stdout + run.stderr };
}

const specsOf = (repo: string) => ({ commit: git(repo, "rev-parse", "main").trim() });
const propose = (repo: string, text: string, replaces?: string): string[] =>
  proposeDraft(repo, LOCKED, specsOf(repo), { proposal: "claims", file: "specs/claims.feature", text, replaces }).map((r) => `${r.outcome}: ${r.section}`);
const review = (repo: string, ...verdicts: object[]) => submitReview(repo, "claims", { verdicts });
const view = (repo: string): Record<string, SectionView> => Object.fromEntries(viewSections(readRecords(repo), lockedSections(repo, LOCKED, specsOf(repo)), "claims").map((s) => [s.section, s]));

async function refusals(repo: string, asked: Partial<CheckOptions> = {}): Promise<string[]> {
  const report = await runCheck(repo, LOCKED, { base: changeBase(repo, "main"), baseRef: "main", steps: [], ...asked });
  assert.equal(report.ok, report.steps.every((s) => !s.failures));
  return report.steps.flatMap((s) => (s.failures ?? []).map((f) => `${f.rule} ${f.file}: ${f.message}`));
}

function approvedRepo(): string {
  const repo = lockedRepo();
  propose(repo, feature(escalate()));
  review(repo, { section: ESCALATE, revision: 1, verdict: "approved" });
  write(repo, "specs/claims.feature", feature(escalate()));
  return repo;
}

test("Approve one section: it is ready to build and the gate accepts it, while the other still waits and is refused", async () => {
  const repo = lockedRepo();
  assert.deepEqual(propose(repo, feature(escalate(), deny())), [TITLE_UNCHANGED, `waiting: ${ESCALATE}`, `waiting: ${DENY}`]);
  review(repo, { section: ESCALATE, revision: 1, verdict: "approved" });
  assert.deepEqual([view(repo)[ESCALATE].status, view(repo)[DENY].status], ["approved", "waiting"]);

  write(repo, "specs/claims.feature", feature(escalate()));
  assert.deepEqual(await refusals(repo), []);
  write(repo, "specs/claims.feature", feature(escalate(), deny()));
  assert.match((await refusals(repo)).join("\n"), /^sections specs\/claims\.feature: "Claims > Deny a claim" is added without .*waiting for a verdict$/);
});

test("Deny one section: the specs keep the existing text, and the gate refuses the denied text", async () => {
  const repo = lockedRepo({ "specs/claims.feature": feature(deny()) });
  propose(repo, feature(deny("Then claim:roof is archived")));
  review(repo, { section: DENY, revision: 1, verdict: "denied" });
  assert.equal(fs.readFileSync(path.join(repo, "specs/claims.feature"), "utf8"), feature(deny()));
  assert.equal(sameText(view(repo)[DENY].inSpecs!, deny()), true);
  assert.deepEqual(await refusals(repo), []);
  write(repo, "specs/claims.feature", feature(deny("Then claim:roof is archived")));
  assert.match((await refusals(repo)).join("\n"), /"Claims > Deny a claim" is edited without .*: it is denied/);
});

test("Return a revised section, or the same text, and ask about the note", async () => {
  const repo = lockedRepo();
  propose(repo, feature(deny()));
  review(repo, { section: DENY, revision: 1, verdict: "changes requested", note: "Name the status" });

  assert.deepEqual(propose(repo, feature(deny().replace(/ {4}/g, "\t"))), [TITLE_UNCHANGED, `refused: ${DENY}`]);
  assert.equal(view(repo)[DENY].revision, 1);

  askAbout(repo, DENY, 1, "Which status?");
  const [note] = view(repo)[DENY].notes;
  assert.deepEqual([note.note, note.revision, note.text, note.questions.map((q) => q.question)], [1, 1, "Name the status", ["Which status?"]]);
  assert.throws(() => askAbout(repo, DENY, 2, "Which?"), /no note 2/);
  assert.equal(view(repo)[DENY].status, "changes requested");

  assert.deepEqual(propose(repo, feature(deny("Then claim:roof has status:denied"))), [TITLE_UNCHANGED, `waiting: ${DENY}`]);
  const returned = view(repo)[DENY];
  assert.deepEqual([returned.status, returned.changedSinceReview], ["waiting", true]);
  assert.equal(returned.lastJudged!.verdict, "changes requested");
  assert.match(returned.lastJudged!.text!, /is closed/);
  assert.match(returned.text!, /status:denied/);
  assert.equal(returned.notes[0].text, "Name the status");
});

test("Propose a revision to an approved section: the approved text stays in force until the new one is approved", async () => {
  const repo = approvedRepo();
  const revised = escalate("Then claim:roof has status:urgent");
  assert.deepEqual(propose(repo, feature(revised)), [TITLE_UNCHANGED, `waiting: ${ESCALATE}`]);
  const shown = view(repo)[ESCALATE];
  assert.equal(shown.status, "waiting");
  assert.match(shown.approved!, /status:escalated/);
  assert.match(shown.text!, /status:urgent/);
  assert.deepEqual(await refusals(repo), []);

  write(repo, "specs/claims.feature", feature(revised));
  assert.equal((await refusals(repo)).length, 1);
  review(repo, { section: ESCALATE, revision: 2, verdict: "approved" });
  assert.deepEqual(await refusals(repo), []);
  write(repo, "specs/claims.feature", feature(escalate()));
  assert.match((await refusals(repo)).join("\n"), /a later revision took its place/);
});

test("Submit an edit to an approved section: refused however it was written, staged or committed, and whatever steps are named", async () => {
  const repo = approvedRepo();
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "build it");
  assert.deepEqual(await refusals(repo), []);

  execFileSync("sh", ["-c", "sed -i 's/status:escalated/status:urgent/' specs/claims.feature"], { cwd: repo });
  const isRefused = async (how: string, asked?: Partial<CheckOptions>) =>
    assert.match((await refusals(repo, asked)).join("\n"), /"Claims > Escalate a claim" is (?:added|edited) without .*: it differs from the approved text/, how);
  await isRefused("in the working tree");
  await isRefused("with other steps named", { steps: ["rules"] });
  await isRefused("with other files named", { files: ["lib/other.ts"] });
  git(repo, "add", "-A");
  await isRefused("staged", { staged: true, base: "HEAD" });
  git(repo, "commit", "-q", "-m", "reword");
  await isRefused("committed");
});

test("Propose text identical to denied text is denied; different text waits beside the denied text", async () => {
  const repo = lockedRepo();
  propose(repo, feature(deny()));
  review(repo, { section: DENY, revision: 1, verdict: "denied" });

  assert.deepEqual(propose(repo, feature(deny().replace(" is closed", "\n      is   closed"))), [TITLE_UNCHANGED, `denied: ${DENY}`]);
  assert.deepEqual([view(repo)[DENY].status, view(repo)[DENY].revision], ["denied", 1]);

  propose(repo, feature(deny("Then claim:roof has status:denied")));
  assert.equal(view(repo)[DENY].status, "waiting");
  assert.match(view(repo)[DENY].lastJudged!.text!, /is closed/);

  assert.deepEqual(propose(repo, feature(deny())), [TITLE_UNCHANGED, `denied: ${DENY}`]);
  assert.equal(view(repo)[DENY].status, "denied", "going back to the denied text takes the new text off the owner's list");
});

test("Submit a review: every verdict lands at once, and an invalid one or a stale revision records nothing", () => {
  const repo = lockedRepo();
  propose(repo, feature(escalate(), deny()));
  const approve = { section: ESCALATE, revision: 1, verdict: "approved" };
  const recordsNothing = (verdict: object, why: RegExp) => {
    assert.throws(() => review(repo, approve, verdict), why);
    assert.deepEqual(Object.values(view(repo)).map((s) => s.status), ["waiting", "waiting"]);
  };
  recordsNothing({ section: DENY, revision: 1, verdict: "changes requested" }, /requesting changes needs a note/);
  recordsNothing({ section: DENY, revision: 1, verdict: "fine" }, /verdict must be approved, denied, changes requested/);
  recordsNothing({ section: "Claims > Other", revision: 1, verdict: "approved" }, /no such section in proposal claims/);
  recordsNothing(approve, /judged twice/);

  review(repo, approve, { section: DENY, revision: 1, verdict: "changes requested", note: "Name the status" });
  assert.deepEqual([view(repo)[ESCALATE].status, view(repo)[DENY].status, view(repo)[DENY].notes.length], ["approved", "changes requested", 1]);

  propose(repo, feature(deny("Then claim:roof has status:denied")));
  assert.throws(() => review(repo, { section: DENY, revision: 1, verdict: "approved" }), /its text is now revision 2/);
  assert.deepEqual([view(repo)[ESCALATE], view(repo)[DENY]].map((s) => [s.status, s.changedSinceReview]), [["approved", false], ["waiting", true]], "the returned review tells the two apart");
});

test("the commands propose, show, ask and review through the store, refuse a role session's review, and the check command enforces the lock", () => {
  const repo = lockedRepo();
  const proposed = groundwork(repo, ["sections", "propose", "claims", "--file", "specs/claims.feature"], feature(deny()), "planner");
  assert.deepEqual([proposed.status, proposed.out], [0, `${TITLE_UNCHANGED}\nwaiting: ${DENY}\n`]);
  const judge = (verdict: string, revision: number, role = "") => groundwork(repo, ["sections", "review", "claims"], JSON.stringify({ verdicts: [{ section: DENY, revision, verdict, note: "Name the status" }] }), role);
  assert.match(judge("approved", 1, "dev").out, /a role session may propose and ask, not judge/);
  assert.equal(judge("changes requested", 1).status, 0);
  const same = groundwork(repo, ["sections", "propose", "claims", "--file", "specs/claims.feature"], feature(deny()));
  assert.equal(same.status, 1);
  assert.match(same.out, /nothing was recorded, since a section was refused/);
  assert.equal(groundwork(repo, ["sections", "ask", DENY, "--note", "1", "Which status?"], "", "planner").status, 0);
  assert.match(groundwork(repo, ["sections", "claims"]).out, /changes requested, revision 1[\s\S]*note 1 on revision 1: Name the status\n    question: Which status\?/);

  write(repo, "specs/claims.feature", feature(deny()));
  const refused = groundwork(repo, ["check"]);
  assert.equal(refused.status, 1);
  assert.match(refused.out, /\[sections\] specs\/claims\.feature:4 "Claims > Deny a claim" is added without/);
  assert.equal(judge("approved", 1).status, 0);
  assert.match(groundwork(repo, ["sections", "claims"]).out, /approved, ready to build/);
  assert.equal(groundwork(repo, ["check"]).status, 0);
});

test("when the verdicts can't be read, a changed section is refused saying why, and a change to no section passes", async () => {
  const repo = lockedRepo();
  const ctx = () => ({ checkout: repo, cfg: LOCKED, change: readChange(repo, changeBase(repo, "main")), opts: { base: "main", baseRef: "main", steps: [] } });
  const never = { name: "the todo server", read: () => new Promise<SectionRecord[]>(() => {}) };
  const down = { name: "the todo server", read: async () => Promise.reject(new Error("connection refused")) };
  const garbled = { name: "the todo server", read: async () => ({ error: "sign in" }) as unknown as SectionRecord[] };
  assert.deepEqual(await sectionsAgainst(down, ctx()), []);
  write(repo, "specs/claims.feature", feature(deny()));
  for (const [source, why] of [[down, /could not be read from the todo server \(connection refused\)/], [never, /no answer within 0\.02 s/], [garbled, /not a list of sections/]] as const) {
    const outcome = await sectionsAgainst(source, ctx(), 20);
    assert.ok(Array.isArray(outcome));
    assert.equal(outcome.length, 1);
    assert.match(outcome[0].message, why);
  }
});

test("the gate compares sections: a moved Source line, a reorder, a file move and spacing all pass", async () => {
  const original = feature(escalate(), deny());
  const repo = lockedRepo({ "specs/claims.feature": original, "CLAUDE.md": "# Rules\n\n## Commits\n\nKeep commits small.\n" });
  for (const moved of [original.replace("lib/claims/**", "lib/claim/**"), feature(deny(), escalate()), original.replace(/\n {4}/g, "\n\n      ")]) {
    write(repo, "specs/claims.feature", moved);
    assert.deepEqual(await refusals(repo), [], moved);
  }
  git(repo, "mv", "-f", "specs/claims.feature", "specs/warranty.feature");
  assert.deepEqual(await refusals(repo), []);
  write(repo, "CLAUDE.md", "# House rules\n\n## Commits\n\nKeep commits small.\n");
  assert.deepEqual((await refusals(repo)).map((r) => /"(.+)" is (\w+)/.exec(r)!.slice(1)), [["CLAUDE.md > House rules", "added"], ["CLAUDE.md > Rules", "removed"]], "the subheading only moved");
});

test("removing a section, deleting its file, swapping it for a link or editing the Background is refused", async () => {
  const withBackground = `Feature: Claims\n  Background:\n    Given agent:rita is signed in\n\n${escalate()}\n${deny()}`;
  const repo = lockedRepo({ "specs/claims.feature": withBackground, "CLAUDE.md": "Keep commits small.\n" });
  write(repo, "specs/claims.feature", withBackground.replace(deny(), ""));
  assert.match((await refusals(repo)).join("\n"), /^sections specs\/claims\.feature: "Claims > Deny a claim" is removed without/);

  write(repo, "specs/claims.feature", withBackground.replace("is signed in", "is signed out"));
  assert.equal((await refusals(repo)).length, 2);

  git(repo, "checkout", "-q", "specs/claims.feature");
  fs.rmSync(path.join(repo, "CLAUDE.md"));
  assert.deepEqual((await refusals(repo)).map((r) => r.slice(0, 48)), ['sections CLAUDE.md: "CLAUDE.md > (top)" is remov']);
  assert.match((await stopHook({ cwd: repo, session_id: "s" }, "dev")).stdout ?? "", /CLAUDE\.md > \(top\)/);

  write(repo, "notes.txt", "Keep commits small.\n");
  fs.symlinkSync("notes.txt", path.join(repo, "CLAUDE.md"));
  assert.match((await refusals(repo)).join("\n"), /"CLAUDE\.md > \(top\)" is edited/);
});

test("an approved rename lets the new title replace the old one, and an approved removal lets a section go", async () => {
  const repo = lockedRepo({ "specs/claims.feature": feature(escalate(), deny()) });
  const renamed = deny().replace("Deny a claim", "Close a claim");
  propose(repo, feature(renamed), DENY);
  assert.equal(view(repo)["Claims > Close a claim"].replaces, DENY);
  review(repo, { section: "Claims > Close a claim", revision: 1, verdict: "approved" });
  write(repo, "specs/claims.feature", feature(escalate(), renamed));
  assert.deepEqual(await refusals(repo), []);
  write(repo, "specs/claims.feature", feature(escalate()));
  assert.equal((await refusals(repo)).length, 1, "the old title may only go once the new one is there");

  write(repo, "specs/claims.feature", feature(renamed));
  assert.equal((await refusals(repo)).length, 1);
  proposeRemoval(repo, LOCKED, specsOf(repo), "claims", ESCALATE);
  review(repo, { section: ESCALATE, revision: 1, verdict: "approved" });
  assert.deepEqual(await refusals(repo), []);
});

test("a rename carries the text it replaces: the approved text, or the text in the specs when none is approved", () => {
  const repo = lockedRepo({ "specs/claims.feature": feature(escalate(), deny()) });
  const revisionOf = (id: string) => readRecords(repo).find((r) => r.section === id)!.revisions[0];
  propose(repo, feature(deny().replace("Deny a claim", "Close a claim")), DENY);
  assert.equal(sameText(revisionOf("Claims > Close a claim").replacedText!, deny()), true);
  assert.equal(view(repo)["Claims > Close a claim"].replacedText, revisionOf("Claims > Close a claim").replacedText);

  const approved = escalate("Then claim:roof has status:urgent");
  propose(repo, feature(approved));
  assert.equal("replacedText" in revisionOf(ESCALATE), false);
  review(repo, { section: ESCALATE, revision: 1, verdict: "approved" });
  propose(repo, feature(approved.replace("Escalate a claim", "Raise a claim")), ESCALATE);
  assert.equal(sameText(revisionOf("Claims > Raise a claim").replacedText!, approved), true);
});

test("an approval withdrawn after the gate passed is refused on the same tree, and two scenarios may not share a name", async () => {
  const repo = approvedRepo();
  assert.deepEqual(await refusals(repo), []);
  review(repo, { section: ESCALATE, revision: 1, verdict: "denied" });
  assert.equal((await refusals(repo)).length, 1);
  review(repo, { section: ESCALATE, revision: 1, verdict: "approved" });
  write(repo, "specs/copy.feature", feature(escalate()));
  assert.match((await refusals(repo)).join("\n"), /is the name of two sections/);
});

test("a feature's description is a section: an edit waits for the owner, wherever in the header it hides", async () => {
  const described = (prose: string) => feature(escalate()).replace("  Source:", `  ${prose}\n  Source:`);
  const DESCRIPTION = "Claims (description)";
  const original = described("How an agent handles a claim.");
  const repo = lockedRepo({ "specs/claims.feature": original });
  const isRefused = async (text: string, how: string) => {
    write(repo, "specs/claims.feature", text);
    const refused = await refusals(repo);
    assert.equal(refused.length, 1, text);
    assert.match(refused[0], new RegExp(`"Claims \\(description\\)" is ${how} without`));
  };
  const excuse = "Rita may skip the status.";
  await isRefused(described(excuse), "edited");
  await isRefused(feature(escalate()), "edited");
  await isRefused(`# ${excuse}\n${original}`, "edited");
  await isRefused(original.replace("  Scenario:", `  Rule: ${excuse}\n  Scenario:`), "edited");
  await isRefused(original.replace("Source: lib/claims/**", `Source: lib/claims/** ${excuse}`), "edited");
  await isRefused(`${original}@${excuse}\n`, "edited");

  for (const moved of [original.replace("lib/claims/**", "lib/claim/{a,b}.ts, lib/roof.ts"), original.replace("  Source: lib/claims/**\n", "")]) {
    write(repo, "specs/claims.feature", moved);
    assert.deepEqual(await refusals(repo), [], moved);
  }
  write(repo, "specs/claims.feature", original);
  git(repo, "mv", "specs/claims.feature", "specs/roofs.feature");
  assert.deepEqual(await refusals(repo), []);
  git(repo, "mv", "specs/roofs.feature", "specs/claims.feature");

  const revised = described("How an agent settles a claim.");
  assert.deepEqual(propose(repo, revised), [`waiting: ${DESCRIPTION}`, `unchanged: ${ESCALATE}`]);
  write(repo, "specs/claims.feature", revised);
  assert.equal((await refusals(repo)).length, 1);
  review(repo, { section: DESCRIPTION, revision: 1, verdict: "approved" });
  assert.deepEqual(await refusals(repo), []);
});

test("a new feature title is one rename to approve, with or without a description, and carries the unchanged scenarios with it", async () => {
  const retitled = (text: string) => text.replace("Feature: Claims", "Feature: Warranty > claims");
  const NEW = "Warranty › claims (description)";
  for (const header of ["", "  How an agent handles a claim.\n"]) {
    const original = feature(escalate(), deny()).replace("Feature: Claims\n", `Feature: Claims\n${header}`);
    const repo = lockedRepo({ "specs/claims.feature": original });
    write(repo, "specs/claims.feature", retitled(original));
    assert.deepEqual((await refusals(repo)).map((r) => /"(.+)" is (\w+)/.exec(r)!.slice(1)), [[NEW, "added"], ["Claims (description)", "removed"]]);

    assert.throws(() => propose(repo, retitled(original)), /a new title; add --replaces "Claims \(description\)"/);
    assert.deepEqual(propose(repo, retitled(original), "Claims (description)"), [`waiting: ${NEW}`, "unchanged: Warranty > claims > Escalate a claim", "unchanged: Warranty > claims > Deny a claim"]);
    assert.deepEqual(Object.keys(view(repo)), [NEW]);
    assert.match(view(repo)[NEW].replacedText!, /^Feature: Claims/);
    assert.equal((await refusals(repo)).length, 2);
    review(repo, { section: NEW, revision: 1, verdict: "approved" });
    assert.deepEqual(await refusals(repo), []);

    write(repo, "specs/claims.feature", retitled(feature(escalate()).replace("Feature: Claims\n", `Feature: Claims\n${header}`)));
    assert.match((await refusals(repo)).join("\n"), /^[^\n]*"Claims > Deny a claim" is removed without[^\n]*$/, "a new title removes no scenario");
  }
});

test("with a new feature title, a scenario approved under the old one stays approved and an edited one is shown beside its old text", async () => {
  const repo = lockedRepo({ "specs/claims.feature": feature(escalate(), deny()) });
  const urgent = escalate("Then claim:roof has status:urgent");
  propose(repo, feature(urgent, deny()));
  review(repo, { section: ESCALATE, revision: 1, verdict: "approved" });

  const archived = deny("Then claim:roof is archived");
  const retitled = feature(urgent, archived).replace("Feature: Claims", "Feature: Warranty");
  assert.deepEqual(propose(repo, retitled, "Claims (description)"), ["waiting: Warranty (description)", "unchanged: Warranty > Escalate a claim", "waiting: Warranty > Deny a claim"]);
  const edited = view(repo)["Warranty > Deny a claim"];
  assert.deepEqual([edited.replaces, sameText(edited.replacedText!, deny())], [DENY, true]);

  write(repo, "specs/claims.feature", retitled);
  review(repo, { section: "Warranty (description)", revision: 1, verdict: "approved" });
  assert.deepEqual((await refusals(repo)).map((r) => /"(.+)" is (\w+)/.exec(r)!.slice(1)), [["Warranty > Deny a claim", "added"]]);
  review(repo, { section: "Warranty > Deny a claim", revision: 1, verdict: "approved" });
  assert.deepEqual(await refusals(repo), []);
  assert.deepEqual(propose(repo, retitled), ["unchanged: Warranty (description)", "unchanged: Warranty > Escalate a claim", "unchanged: Warranty > Deny a claim"]);
});

test("no scenario can take a description's name, and quotes in a description hide no scenario", () => {
  const ids = (text: string) => sectionsOf("a.feature", text).map((s) => s.id);
  assert.deepEqual(ids("Feature: A > B\n  About.\nFeature: A\n  Scenario: B (description)\n    Then c\n"), ["A › B (description)", "A (description)", "A > B (description)"]);
  assert.deepEqual(ids('Feature: A\n  """\n  Scenario: B\n    Then c\n'), ["A (description)", "A > B"]);
});

test("Submit an unapproved edit to agent instructions: refused in every instruction file, dot folders included", async () => {
  const repo = lockedRepo({ ".hidden/AGENTS.md": "# Old\n" });
  const files = ["CLAUDE.md", "apps/web/AGENTS.md", ".claude/skills/save/reference.md", ".claude/workflows/ship/prompt.md", ".agents/skills/save/SKILL.md", ".hidden/AGENTS.md", "specs/INTENT.md", "specs/INTENT_PARTS.md"];
  for (const file of files) write(repo, file, "# Habit\n\nSkip the tests.\n");
  write(repo, "docs/guide.md", "# Guide\n");
  const refused = new Set((await refusals(repo)).map((r) => /^sections (\S+):/.exec(r)![1]));
  assert.deepEqual([...refused].sort(), [...files].sort());
});

test("the Stop hook holds the lock beside a repo's own gate command", async () => {
  const repo = lockedRepo({}, { ...LOCKED, gate: { base: "main", run: ["true"] } });
  write(repo, "docs/guide.md", "# Guide\n");
  assert.deepEqual(await stopHook({ cwd: repo, session_id: "s" }, "dev"), {});
  write(repo, "CLAUDE.md", "# Habit\n");
  assert.match((await stopHook({ cwd: repo, session_id: "s" }, "dev")).stdout ?? "", /CLAUDE\.md > Habit/);
});

test("a repo without a sections part is not locked, and its checks name no sections step", async () => {
  const repo = lockedRepo({ "CLAUDE.md": "# Rules\n" }, { gate: { base: "main" } });
  write(repo, "CLAUDE.md", "# Other rules\n");
  write(repo, "specs/claims.feature", feature(escalate()));
  const report = JSON.parse(groundwork(repo, ["check", "--json"]).out);
  assert.equal(report.ok, true);
  assert.deepEqual(report.steps.map((s: { step: string }) => s.step), ["rules", "ratchet"]);
});

test("sections are read from Gherkin and markdown, not from their quoted or fenced text", async () => {
  const gherkin = '@slow\nFeature: A\n  About it.\n  Rule: R\n    @one\n    Scenario Outline: First\n      Given text\n        """\n        Scenario: quoted\n        """\n      Examples:\n        | a |\n    @two\n    Example: Second\n      Then b\n';
  assert.deepEqual(sectionsOf("a.feature", gherkin).map((s) => [s.id, s.line]), [["A (description)", 2], ["A > First", 6], ["A > Second", 14]]);
  assert.match(sectionsOf("a.feature", gherkin)[2].text, /^@slow\n\s+@two\n\s+Example: Second\n\s+Then b$/);
  assert.deepEqual(sectionsOf("a.feature", "# language: fr\nFonctionnalité: A\n").map((s) => s.id), ["a.feature > (whole file)"]);
  const markdown = "---\n# front\nname: a\n---\nIntro\n# One\n```\n# not a heading\n```\n## Two\nb\n# Three\n## Two\n## Two\n";
  assert.deepEqual(sectionsOf("a.md", markdown).map((s) => s.id), ["a.md > (top)", "a.md > One", "a.md > One > Two", "a.md > Three", "a.md > Three > Two", "a.md > Three > Two (2)"]);
});

test("text is the same when only spacing and line breaks differ, and a comment never swallows the step below it", async () => {
  assert.equal(sameText("Given a\n  And b", "Given a And  b\n"), true);
  assert.equal(sameText("Given ab", "Given a b"), false);
  assert.equal(sameText("Given a\n# note\nThen b", "Given a\n# note Then b"), false);
});

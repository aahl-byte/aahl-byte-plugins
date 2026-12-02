import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { harness, pipelineConfig } from "../rh/fleet.rh.ts";
import { runHarness } from "../lib/harness/run.ts";
import { claimedByFleet, fleetDir } from "../lib/fleet/store.ts";
import { checkOwners } from "../jobs/fleet/classify.ts";
import type { ReviewAnswer, SessionSpec } from "../lib/types.ts";
import type { Observation } from "../lib/tune/types.ts";
import type { FleetClass, FleetClasses, FleetLine } from "../lib/fleet/types.ts";
import { fakeIo, fail, ok, tmpDir, type Call } from "./helpers.ts";

const BRIEF = "agents/devpipe-build.md";
const at = "2026-12-01T10:00:00Z";
const miss = (key: string, more: Partial<Observation> = {}): Observation => ({ at, source: "reviews", key, what: `miss ${key}`, ...more });
const fromBrief = { ref: { origin: { stage: "build", agent: "devpipe-build", brief: BRIEF } } };

/** Two project stores and the fleet store under a fresh data root, and the classes a classify session would return. */
function world({ classes, review = "merge" }: { classes?: (s: SessionSpec, n: number) => FleetClasses; review?: string } = {}) {
  const data = tmpDir();
  const env = { ...process.env, GROUNDWORK_DATA: data };
  const write = (store: string, source: string, lines: Observation[]) => {
    fs.mkdirSync(path.join(data, store, "observations"), { recursive: true });
    fs.writeFileSync(path.join(data, store, "observations", `${source}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  };
  write("p-a", "reviews", [miss("a1", fromBrief), miss("a3"), miss("a4")]);
  write("p-a", "requests", [miss("a2", { source: "requests", tool: "Todo_Get" })]);
  write("p-b", "reviews", [miss("b1", fromBrief)]);
  write("p-b", "requests", [miss("b2", { source: "requests", tool: "Todo_Get" })]);
  const devpipe = tmpDir();
  const groundwork = tmpDir();
  const fleetCfg = {
    projects: ["devpipe", "projects", "--json"],
    devpipe: { repo: devpipe, base: "main", ship: "local", gate: ["npm", "test"] },
    groundwork: { repo: groundwork },
    review: { modes: { fleet: review } },
  };
  fs.mkdirSync(fleetDir(env), { recursive: true });
  fs.writeFileSync(path.join(fleetDir(env), "config.jsonc"), JSON.stringify(fleetCfg));

  const CLASSES: FleetClasses = {
    classes: [
      { id: "brief-misleads", summary: "the build brief sends agents to the wrong spec", observations: ["p-a:a1", "p-b:b1"], fix: { kind: "prose", why: "a brief", plan: "fix the brief" }, fixture: "p-a:a1", owner: "devpipe", site: BRIEF },
      { id: "todo-cut", summary: "Todo_Get cuts long notes", observations: ["p-a:a2", "p-b:b2"], fix: { kind: "tool", why: "a tool", plan: "add a note read" }, fixture: null, owner: "groundwork", site: "Todo_Get" },
      { id: "repo-x", summary: "a repo mistake", observations: ["p-a:a3", "p-a:a4"], fix: { kind: "lint", why: "lint", plan: "a lint rule" }, fixture: "p-a:a3", owner: "repo", site: null },
    ],
    skipped: [],
    questions: [],
  };
  const approve: ReviewAnswer = { verdict: "approve", summary: "fixes the brief", findings: [], checked: [] };
  const { io, calls, sessions } = fakeIo({
    run: (program, args) => {
      if (program === "devpipe") return ok(JSON.stringify({ projects: [{ key: "p-a", checkout: tmpDir() }, { key: "p-b", checkout: tmpDir() }] }));
      if (program === "git" && args[0] === "worktree" && args[1] === "add") {
        fs.mkdirSync(args[4], { recursive: true });
        return ok();
      }
      if (program === "git" && args[0] === "rev-parse") return fail();
      if (program === "git" && args[0] === "ls-remote") return ok("");
      if (program === "git" && args[0] === "status") return ok(args.includes("--untracked-files=no") ? "" : ` M ${BRIEF}\n`);
      if (program === "git" && args[0] === "symbolic-ref") return ok("main\n");
      if (program === "git" && args[0] === "diff") return ok(`diff --git a/${BRIEF} b/${BRIEF}\n`);
      if (program === "todo") return ok("added fleet-todo-get-cuts-long-notes\n");
      return ok();
    },
    session: (s, n) => {
      if (s.kind === "classify") return { structured: classes ? classes(s, n) : CLASSES };
      if (s.kind === "review") return { structured: approve };
      return { structured: { class: "brief-misleads", outcome: "built", subject: "fix(brief): point build at the spec", changes: ["pointing the build brief at specs/"], proof: "npm test passed" } };
    },
  });
  const run = (opts: { round?: string } = {}) => {
    const saved = process.env.GROUNDWORK_DATA;
    process.env.GROUNDWORK_DATA = data;
    return runHarness(harness, { repo: devpipe, out: path.join(fleetDir(env), "rounds", "fleet"), ...opts }, io).finally(() => (process.env.GROUNDWORK_DATA = saved));
  };
  return { data, env, devpipe, groundwork, calls, sessions, run };
}

const gitCalls = (calls: Call[], cwd?: string) => calls.filter((c) => c.program === "git" && (!cwd || c.cwd === cwd)).map((c) => c.args.join(" "));

test("a fleet round reads every project's store, classes the misses with owners, and routes each class to its owner", async () => {
  const w = world();
  const r = await w.run();
  const lines = r.lines as FleetLine[];
  assert.deepEqual(lines.map((l) => [l.class, l.owner, l.outcome]), [
    ["brief-misleads", "devpipe", "merged"],
    ["todo-cut", "groundwork", "todo-filed"],
    ["repo-x", "repo", "left-to-repo"],
  ]);

  const classify = w.sessions.find((s) => s.kind === "classify") as SessionSpec;
  assert.deepEqual([classify.model, classify.effort, classify.cwd], ["fable", "high", w.devpipe]);
  const pending: Observation[] = JSON.parse(fs.readFileSync(path.join(r.roundDir, "pending.json"), "utf8"));
  assert.deepEqual(pending.map((o) => o.key).sort(), ["p-a:a1", "p-a:a2", "p-a:a3", "p-a:a4", "p-b:b1", "p-b:b2"]);
  assert.equal(pending.find((o) => o.key === "p-b:b1")?.project, "p-b");

  // The pipeline's class is built in a worktree of its repo, gated, committed, reviewed and merged into main locally.
  const build = w.sessions.find((s) => s.kind === "build") as SessionSpec;
  assert.equal(build.cwd, path.join(fleetDir(w.env), "worktrees", "fleet-brief-misleads"));
  assert.ok(gitCalls(w.calls).includes(`worktree add -b fleet-brief-misleads ${path.join(fleetDir(w.env), "worktrees", "fleet-brief-misleads")} main`));
  assert.ok(w.calls.some((c) => c.program === "npm" && c.cwd === build.cwd), "the fleet's gate runs in the worktree");
  assert.ok(!w.calls.some((c) => c.program === "gh" || (c.program === "git" && c.args[0] === "push")), "a local repo pushes nothing and opens no PR");
  assert.ok(gitCalls(w.calls, w.devpipe).includes("merge --no-ff --no-edit fleet-brief-misleads"), "merged in the pipeline's main checkout");
  assert.equal(lines[0].pr, "local:fleet-brief-misleads");

  const todo = w.calls.find((c) => c.program === "todo") as Call;
  assert.equal(todo.cwd, w.groundwork);
  assert.match(todo.args[todo.args.indexOf("--request") + 1], /^\*\*Todo_Get cuts long notes\*\*[\s\S]*- `p-b:b2`: miss b2/);
  assert.equal(lines[1].todo, "added fleet-todo-get-cuts-long-notes");

  assert.deepEqual([...claimedByFleet("p-a", w.env)].sort(), ["a1", "a2"], "the repo's own tune leaves the pipeline's and groundwork's misses alone");
  assert.match(fs.readFileSync(path.join(r.roundDir, "summary.md"), "utf8"), /\| `brief-misleads` \| devpipe \| `agents\/devpipe-build.md` \| p-a, p-b \|/);

  const next = await w.run();
  assert.deepEqual(next.lines, [], "a class routed once isn't offered again");
});

test("an owner the misses don't support gets one fresh classify session told why", async () => {
  const wrong = (n: number): FleetClasses => {
    const c: FleetClass = { id: "x", summary: "s", observations: ["p-a:a1", "p-b:b1"], fix: { kind: "prose", why: "w", plan: "p" }, fixture: "p-a:a1", owner: n === 1 ? "repo" : "devpipe", site: n === 1 ? null : BRIEF };
    const rest: FleetClass[] = [
      { id: "todo-cut", summary: "s", observations: ["p-a:a2", "p-b:b2"], fix: { kind: "tool", why: "w", plan: "p" }, fixture: null, owner: "groundwork", site: "Todo_Get" },
      { id: "repo-x", summary: "s", observations: ["p-a:a3", "p-a:a4"], fix: { kind: "lint", why: "w", plan: "p" }, fixture: "p-a:a3", owner: "repo", site: null },
    ];
    return { classes: [c, ...rest], skipped: [], questions: [] };
  };
  const w = world({ classes: (_s, n) => wrong(n), review: "advise" });
  await w.run();
  const classifies = w.sessions.filter((s) => s.kind === "classify");
  assert.equal(classifies.length, 2);
  assert.match(classifies[1].prompt, /class x: its misses come from p-a, p-b, so no one repo owns it/);
});

test("the owner checks: a repo class comes from one repo, a devpipe class shares its origin, a groundwork class names its tool", () => {
  const pending = [
    miss("p-a:1", { project: "p-a", ...fromBrief }),
    miss("p-b:2", { project: "p-b", ref: { origin: { brief: "agents/other.md" } } }),
    miss("p-a:3", { project: "p-a", rule: "relatedTest" }),
    miss("fleet:4", { project: "fleet" }),
  ];
  const cls = (owner: FleetClass["owner"], site: string | null, observations: string[]): FleetClass => ({ id: owner, summary: "", observations, fix: { kind: "prose", why: "", plan: "" }, fixture: null, owner, site });
  assert.deepEqual(checkOwners([cls("repo", null, ["p-a:3", "fleet:4"])], pending), [
    "class repo: its misses come from p-a, fleet, so no one repo owns it; its owner is devpipe or groundwork",
    "class repo: the fleet store's misses belong to no repo; its owner is devpipe or groundwork",
  ]);
  assert.deepEqual(checkOwners([cls("devpipe", BRIEF, ["p-a:1", "p-b:2"])], pending), [`class devpipe: p-b:2 came from elsewhere than ${BRIEF}`]);
  assert.deepEqual(checkOwners([cls("devpipe", "build/devpipe-build", ["p-a:1"])], pending), [], "stage/agent names the site too");
  assert.deepEqual(checkOwners([cls("groundwork", "relatedTest", ["p-a:3", "p-a:1"])], pending), ["class groundwork: p-a:1 name no tool or rule relatedTest"]);
  assert.deepEqual(checkOwners([cls("devpipe", null, ["p-a:1"])], pending), ["class devpipe: a devpipe class names in site what its misses share"]);
});

test("the pipeline's repo without a groundwork store builds in git worktrees under the fleet store and needs the fleet's gate", () => {
  const env = { ...process.env, GROUNDWORK_DATA: tmpDir() };
  const repo = tmpDir();
  const { config, rules } = pipelineConfig({ projects: ["x"], devpipe: { repo, ship: "local", gate: ["npm", "test"] }, sessions: { "fleet.classify": { model: "opus" } } }, env);
  assert.equal(rules, false);
  assert.deepEqual([config.gate?.run, config.git?.ship, config.sessions?.["fleet.classify"]?.model], [["npm", "test"], "local", "opus"]);
  assert.equal(config.worktrees?.dir, path.join(fleetDir(env), "worktrees"));
  assert.throws(() => pipelineConfig({ projects: ["x"], devpipe: { repo } }, env), /needs devpipe.gate/);
});

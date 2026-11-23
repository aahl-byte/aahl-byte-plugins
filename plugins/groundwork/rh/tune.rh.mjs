#!/usr/bin/env node
// The tune runner harness: turns each mistake class seen twice into a fix proven on the real violation.
// Code runs every step and every git command; AI runs only the classify and build sessions.
import fs from "node:fs";
import path from "node:path";
import { readConfig } from "../lib/config.mjs";
import { checkedSession, pick } from "../lib/sessions.mjs";
import {
  MINUTE,
  PLUGIN,
  brief,
  commitSubject,
  gateEnv,
  groundwork,
  hasChanges,
  mainCheckout,
  nextRound,
  parseArgs,
  realIo,
  roundRecords,
  runGate,
  runMain,
  sessionSettings,
  settingsSpec,
  ship,
  tail,
  worktrees,
} from "../lib/rh.mjs";

export const meta = {
  why: "Turns repeated agent mistakes into fixes proven on the real violation, with every git step in code.",
  layer: "check",
  takes: [],
};

const DAY = 24 * 60 * MINUTE;

function loadSchema(name) {
  const { $schema, title, description, ...schema } = JSON.parse(fs.readFileSync(path.join(PLUGIN, "schemas", name), "utf8"));
  return schema;
}
const CLASSES = loadSchema("classes.schema.json");
const BUILD = loadSchema("build.schema.json");

export const SESSIONS = {
  classify: { tools: ["Read", "Grep", "Glob"], model: "sonnet", effort: "high", timeoutMin: 60 },
  build: { role: "dev", model: "opus", effort: "xhigh", timeoutMin: 120 },
};

export const STAGES = [
  { stage: "collect", by: "code", does: "read .groundwork/observations/ minus misses a shipped class used; stop when fewer than repeatsBeforeConvert remain" },
  { stage: "classify", by: "session", brief: "briefs/tune-classify.md", returns: "schemas/classes.schema.json", ...SESSIONS.classify },
  { stage: "check", by: "code", does: "every key used once, classes big enough, fixtures from their own misses; a rejected answer gets one fresh session" },
  { stage: "build", by: "session", each: "class", worktree: true, brief: "briefs/tune-build.md", returns: "schemas/build.schema.json", ...SESSIONS.build },
  { stage: "prove", by: "code", does: "groundwork rules prove for each rule built; a failed proof gets one fresh build session" },
  { stage: "gate", by: "code", does: "the gate on the worktree" },
  { stage: "ship", by: "code", does: "commit, push and open one PR per class into the base branch" },
  { stage: "record", by: "code", does: "one line per class in .groundwork/rounds/tune/runs.jsonl, naming the misses it used" },
];

/** Misses still waiting: one per key, within sinceDays, minus keys a shipped class already used. */
export function pendingObservations(repo, { now, sinceDays, shipped }) {
  const dir = path.join(repo, ".groundwork", "observations");
  const since = now.getTime() - sinceDays * DAY;
  const byKey = new Map();
  const unreadable = [];
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl")).sort() : [];
  for (const f of files) {
    fs.readFileSync(path.join(dir, f), "utf8")
      .split("\n")
      .forEach((line, n) => {
        if (!line.trim()) return;
        let o;
        try {
          o = JSON.parse(line);
        } catch {
          unreadable.push(`${f}:${n + 1}`);
          return;
        }
        if (!o.key || !o.what || shipped.has(o.key) || Date.parse(o.at) < since) return;
        byKey.set(o.key, o);
      });
  }
  return { observations: [...byKey.values()].sort((a, b) => String(a.at).localeCompare(String(b.at))), unreadable };
}

/** The classify schema for one round: the observation keys pinned, so a class can only cite misses that exist. */
export function classifySchema(keys) {
  const s = structuredClone(CLASSES);
  const cls = s.properties.classes.items.properties;
  cls.observations.items = { enum: keys };
  cls.fixture = { anyOf: [{ enum: keys }, { type: "null" }], description: cls.fixture.description };
  s.properties.skipped.items.properties.key = { enum: keys };
  return s;
}

/** Every problem with a classify answer: each key used once, classes big enough, a fixture drawn from its own class. */
export function checkClasses(answer, keys, repeats) {
  const errors = [];
  const known = new Set(keys);
  const usedBy = new Map();
  const use = (key, where) => {
    if (!known.has(key)) errors.push(`${where}: ${key} is not an observation this round`);
    else if (usedBy.has(key)) errors.push(`${where}: ${key} is already in ${usedBy.get(key)}`);
    else usedBy.set(key, where);
  };
  const ids = new Set();
  for (const c of answer.classes ?? []) {
    const where = `class ${c.id}`;
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(c.id ?? "")) errors.push(`${where}: the id must be kebab-case`);
    if (ids.has(c.id)) errors.push(`${where}: the id is used twice`);
    ids.add(c.id);
    const own = c.observations ?? [];
    if (own.length < repeats) errors.push(`${where}: it has ${own.length} observations, and a class needs at least ${repeats}`);
    own.forEach((k) => use(k, where));
    if (c.fix?.kind === "tool") {
      if (c.fixture !== null) errors.push(`${where}: a tool class has no fixture, so set fixture to null`);
    } else if (!own.includes(c.fixture)) errors.push(`${where}: the fixture must be one of the class's own observations`);
  }
  for (const s of answer.skipped ?? []) use(s.key, "skipped");
  for (const k of keys) if (!usedBy.has(k)) errors.push(`${k} is in no class and is not skipped`);
  return errors;
}

/** The build schema for one class: its id pinned, so the answer can't name another class. */
export function buildSchema(id) {
  const s = structuredClone(BUILD);
  s.properties.class = { const: id };
  return s;
}

function select(classes, only) {
  if (!only?.length) return classes;
  return only.map((id) => {
    const found = classes.find((c) => c.id === id);
    if (!found) throw new Error(`${id} is not a class in this round`);
    return found;
  });
}

function classBlock(cls, byKey) {
  return [
    "## Your class",
    "",
    `id: ${cls.id}`,
    `summary: ${cls.summary}`,
    `fix: ${cls.fix.kind}`,
    `why this kind: ${cls.fix.why}`,
    `plan: ${cls.fix.plan}`,
    "",
    "## Its misses",
    "",
    ...cls.observations.map((k) => `- ${k === cls.fixture ? "(the fixture) " : ""}${JSON.stringify(byKey.get(k))}`),
  ].join("\n");
}

async function prove(io, wt, rules) {
  if (!rules.length) return { pass: true, rules: [], note: "no rule to prove; the gate is the check" };
  const results = [];
  for (const id of rules) {
    const [program, ...args] = groundwork("rules", "prove", id, "--json");
    const r = await io.run(program, args, { cwd: wt, timeoutMs: 10 * MINUTE });
    results.push({ id, pass: r.exit === 0, tail: tail(`${r.stdout}\n${r.stderr}`, 20) });
  }
  const failed = results.filter((r) => !r.pass);
  return { pass: failed.length === 0, rules: results.map(({ id, pass }) => ({ id, pass })), tail: failed.map((r) => `${r.id}:\n${r.tail}`).join("\n\n") };
}

const prBody = (cls, said) =>
  [
    `- converting \`${cls.id}\`: ${cls.summary}`,
    `- choosing ${cls.fix.kind}: ${cls.fix.why}`,
    ...(said.changes ?? []).map((c) => `- ${c}`),
    `- proving: ${said.proof}`,
    `- drawing on ${cls.observations.length} observations: ${cls.observations.map((k) => `\`${k}\``).join(", ")}`,
  ].join("\n");

function summary({ round, base, pending, repeats, classes, outcomes }) {
  const out = [`# Tune ${round}`, "", `Base ${base}. ${pending.length} observations pending; a class needs ${repeats}.`, ""];
  if (classes) {
    out.push("## Classes", "", "| class | fix | misses | plan |", "|---|---|---|---|");
    for (const c of classes.classes) out.push(`| \`${c.id}\` | ${c.fix.kind} | ${c.observations.length} | ${c.fix.plan} |`);
    out.push("");
    if (classes.skipped?.length) out.push("## Skipped", "", ...classes.skipped.map((s) => `- \`${s.key}\`: ${s.why}`), "");
    if (classes.questions?.length) out.push("## Questions for a person", "", ...classes.questions.map((q) => `- \`${q.class ?? "round"}\`: ${q.question}`), "");
  }
  if (outcomes.length) {
    out.push("## Outcomes", "", "| class | outcome | prove | gate | PR | build $ | minutes |", "|---|---|---|---|---|---|---|");
    for (const o of outcomes) {
      const mark = (x) => (x ? (x.pass ? "pass" : "fail") : "-");
      out.push(`| \`${o.class}\` | ${o.outcome} | ${mark(o.prove)} | ${mark(o.gate)} | ${o.pr ?? "-"} | ${o.build?.costUsd?.toFixed(2) ?? "-"} | ${((o.build?.durationMs ?? 0) / MINUTE).toFixed(1)} |`);
    }
    out.push("");
  }
  return out.join("\n");
}

/** Runs one tune round. `io` supplies run, session, now and log, so tests can stand in for the world. */
export async function runTune(opts, io = realIo()) {
  const repo = opts.repo;
  const cfg = readConfig(repo);
  const base = opts.base ?? cfg.worktrees?.base ?? cfg.gate?.base ?? "origin/main";
  const prBase = base.replace(/^origin\//, "");
  const repeats = cfg.observe?.repeatsBeforeConvert ?? 2;
  const settings = sessionSettings("tune", SESSIONS, cfg);
  const round = opts.round ?? nextRound(opts.out ?? path.join(repo, ".groundwork", "rounds", "tune"));
  const rec = roundRecords(repo, "tune", round, opts.out);

  const shipped = new Set(rec.runs().filter((r) => r.outcome === "pr-open").flatMap((r) => r.observations ?? []));
  const { observations: pending, unreadable } = pendingObservations(repo, { now: io.now(), sinceDays: cfg.observe?.sinceDays ?? 30, shipped });
  for (const at of unreadable) io.log(`${round}: skipping the unreadable observation at ${at}`);
  rec.write("observations.jsonl", pending.map((o) => JSON.stringify(o) + "\n").join(""));

  let classes = null;
  let plan = [];
  const outcomes = [];
  const done = () => ({ roundDir: rec.dir, pending, classes, plan, outcomes });
  const writeSummary = () => rec.write("summary.md", summary({ round, base, pending, repeats, classes, outcomes }));

  if (pending.length < repeats) {
    writeSummary();
    io.log(`${round}: ${pending.length} observations pending and a class needs ${repeats}, so there is nothing to convert`);
    return done();
  }

  const keys = pending.map((o) => o.key);
  if (opts.classify) {
    const answer = JSON.parse(fs.readFileSync(opts.classify, "utf8"));
    const errors = checkClasses(answer, keys, repeats);
    if (errors.length) throw new Error(`${opts.classify} is invalid: ${errors.slice(0, 5).join("; ")}`);
    classes = { ...answer, round };
  } else {
    const s = settings.classify;
    io.log(`${round}: classify session (${s.model}, ${s.effort}) on ${pending.length} observations`);
    const prompt = [
      brief("tune-classify"),
      "## This round",
      "",
      `The round folder is ${rec.dir}; the observations are ${rec.file("observations.jsonl")}, ${pending.length} lines.`,
      `A class needs at least ${repeats} observations. Return the classes as structured output.`,
    ].join("\n");
    const accept = (answer) => {
      const errors = checkClasses(answer, keys, repeats);
      return errors.length ? { errors } : { value: answer };
    };
    const r = await checkedSession(
      io,
      { kind: "classify", cwd: repo, ...settingsSpec(s), schema: classifySchema(keys), addDirs: [rec.dir], prompt, logFile: rec.sessionLog("classify") },
      accept
    );
    if (!r.ok) throw new Error(`classify is invalid after ${r.sessions.length} sessions: ${r.errors.slice(0, 5).join("; ")}`);
    classes = { ...r.value, round, session: pick(r.session) };
  }
  rec.write("classes.json", classes);
  plan = select(classes.classes, opts.classes);
  writeSummary();
  io.log(`${round}: ${classes.classes.length} classes, ${plan.length} to build${opts.dryRun ? " (dry run: stopping here)" : ""}`);
  if (opts.dryRun) return done();

  await io.run("git", ["fetch", "--quiet", "origin"], { cwd: repo });
  const byKey = new Map(pending.map((o) => [o.key, o]));
  const wts = worktrees(io, repo, cfg, base);
  for (const cls of plan) {
    const outcome = await buildClass(cls);
    outcomes.push(outcome);
    rec.append(outcome);
    writeSummary();
    io.log(`${round}: ${cls.id} ${outcome.outcome}${outcome.pr ? ` ${outcome.pr}` : ""}`);
  }
  return done();

  async function buildClass(cls) {
    const o = { ts: io.now().toISOString(), round, class: cls.id, fix: cls.fix.kind, observations: cls.observations };
    let keep = false;
    try {
      o.branch = await wts.freshName(`tune-${cls.id}`);
      o.worktree = await wts.create(o.branch);
      const s = settings.build;
      let said = null;
      let retry = [];
      for (let attempt = 1; attempt <= 2; attempt++) {
        const build = await io.session({
          kind: "build",
          cwd: o.worktree,
          ...settingsSpec(s),
          schema: buildSchema(cls.id),
          addDirs: [rec.dir],
          env: gateEnv(cfg, base),
          prompt: [brief("tune-build"), classBlock(cls, byKey), ...retry].join("\n"),
          logFile: rec.sessionLog(`${o.branch}.build-${attempt}`),
        });
        said = build.structured;
        o.build = { ...pick(build), attempt, outcome: said?.outcome ?? null, subject: said?.subject ?? null, changes: said?.changes ?? [], rules: said?.rules ?? [], proof: said?.proof ?? null, notes: said?.notes ?? null };
        if (!said) {
          o.outcome = "build-failed";
          keep = true;
          return o;
        }
        if (said.outcome === "question") {
          o.outcome = "question";
          o.question = said.question ?? null;
          keep = await hasChanges(io, o.worktree);
          return o;
        }
        if (said.outcome === "no-change" || !(await hasChanges(io, o.worktree))) {
          o.outcome = "no-change";
          keep = await hasChanges(io, o.worktree);
          return o;
        }
        o.prove = await prove(io, o.worktree, said.rules ?? []);
        if (o.prove.pass) break;
        if (attempt === 2) {
          o.outcome = "prove-failed";
          keep = true;
          return o;
        }
        retry = ["", "## The last session's proof failed", "", "Its changes are still in this worktree. Fix them so every rule proves.", "", "```", o.prove.tail, "```"];
      }

      o.gate = await runGate(io, cfg, o.worktree, base);
      if (!o.gate.pass) {
        o.outcome = "gate-failed";
        keep = true;
        return o;
      }
      const subject = commitSubject(said.subject, `chore(rules): ${cls.summary}`);
      o.pr = await ship(io, o.worktree, { branch: o.branch, prBase, subject, bullets: said.changes ?? [], body: prBody(cls, said) });
      o.outcome = "pr-open";
      return o;
    } catch (err) {
      o.outcome = "error";
      o.error = err.message;
      keep = true;
      return o;
    } finally {
      o.finished = io.now().toISOString();
      if (o.worktree && !keep && !opts.keep) await wts.remove(o.branch).catch((e) => (o.cleanupError = e.message));
    }
  }
}

export const HELP = `groundwork tune: turn each mistake class seen twice into a fix proven on the real violation

  node tune.rh.mjs [--repo <main checkout>] [--round <name>] [--out <dir>] [--base <ref>]
                   [--dry-run] [--classes <id,id>] [--classify <classes.json>] [--keep]

  --repo      the repo's main checkout (default: the one holding the current directory)
  --round     the round's name (default: round-N, one past the highest)
  --out       where rounds are written (default: <repo>/.groundwork/rounds/tune)
  --base      the ref fixes build on (default: worktrees.base in the config)
  --dry-run   collect and classify only
  --classes   build only these classes, in this order
  --classify  reuse a classes.json instead of running a classify session
  --keep      keep every worktree`;

async function main(argv) {
  const opts = parseArgs(argv, { lists: ["--classes"], files: ["--classify"] });
  if (opts.help) {
    console.log(HELP);
    return 0;
  }
  opts.repo = mainCheckout(opts.repo ?? process.cwd());
  const { roundDir, plan, outcomes } = await runTune(opts);
  console.log(`tune: ${plan.length} planned, ${outcomes.length} built; summary ${path.join(roundDir, "summary.md")}`);
  return outcomes.some((o) => o.outcome === "error") ? 1 : 0;
}

runMain("tune", import.meta.url, main);

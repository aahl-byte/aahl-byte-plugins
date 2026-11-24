// Composes a runner harness from job files. A job declares the data it needs and gives and the side effects it
// causes; the harness is a sequence of stages, with `each` for a per-item pipeline and `retry` for a repeated group.
import path from "node:path";
import fs from "node:fs";
import { checkedSession, pick } from "./sessions.mjs";
import { brief, gateEnv, mainCheckout, nextRound, parseArgs, realIo, roundRecords, runMain, settingsSpec, worktrees } from "./rh.mjs";

/** The kinds a job's `effects` may name, as `kind:target`, e.g. `gh:pr-create` or `appends:.groundwork/observations/cleanup.jsonl`. */
export const EFFECT_KINDS = ["git", "gh", "worktree", "runs", "writes", "appends"];

/** Every harness takes these, besides its own params. */
export const BUILT_IN_PARAMS = ["repo", "round"];

const STOP = Symbol("stop");

/** Ends the item's pipeline, or at the top level the run, with an outcome. `keep` keeps the item's worktree; `detail` is what a retry passes on. */
export const stop = (outcome, { keep = false, value, detail, error } = {}) => ({ [STOP]: true, outcome, keep, value, detail, error });
export const isStop = (x) => Boolean(x?.[STOP]);

/** A code job: `run(env, needs)` returns the value it gives, or a stop. */
export function job(def) {
  for (const k of ["id", "why", "gives", "run"]) if (!def[k]) throw new Error(`job ${def.id ?? "(no id)"} has no ${k}`);
  for (const e of def.effects ?? []) {
    if (!EFFECT_KINDS.includes(e.split(":")[0])) throw new Error(`job ${def.id}: effect "${e}" is not one of ${EFFECT_KINDS.join(", ")}`);
  }
  return { kind: "job", needs: [], effects: [], record: true, ...def };
}

/**
 * A session job: one headless session from `brief`, on `session` settings that config's sessions["<id>"] overrides.
 * With `accept`, a rejected answer gets one fresh session told why. `result` turns the answer into the value or a stop.
 * The session runs in the worktree when the job needs one, else in the repo, unless `cwd(needs)` says otherwise.
 */
export function sessionJob(def) {
  const short = def.id.split(".").pop();
  return job({
    ...def,
    async run(env, needs) {
      const settings = { ...def.session, ...env.cfg.sessions?.[def.id] };
      const prompt = [brief(def.brief), (await def.prompt?.(needs, env)) ?? "", failureBlock(needs.failure)].filter(Boolean).join("\n");
      const log = [env.branch, short, env.attempt > 1 ? `attempt-${env.attempt}` : null].filter(Boolean).join(".");
      const spec = {
        kind: short,
        cwd: def.cwd ? def.cwd(needs) : (needs.worktree ?? needs.repo),
        ...settingsSpec(settings),
        schema: typeof def.schema === "function" ? def.schema(needs) : def.schema,
        addDirs: [env.rec.dir],
        ...(def.gateEnv ? { env: gateEnv(env.cfg, needs.base) } : {}),
        prompt,
        logFile: env.rec.sessionLog(log),
      };
      env.io.log(`${env.round}: ${short} session (${settings.model}, ${settings.effort})`);
      const finish = (answer, s) => (def.result ? def.result(answer, needs, env, pick(s)) : { ...answer, session: pick(s) });
      if (!def.accept) {
        const s = await env.io.session(spec);
        return finish(s.structured ?? null, s);
      }
      const r = await checkedSession(env.io, spec, (answer) => def.accept(answer, needs, env));
      if (!r.ok) throw new Error(`${def.id} is invalid after ${r.sessions.length} sessions: ${r.errors.slice(0, 5).join("; ")}`);
      return finish(r.value, r.session);
    },
  });
}

const failureBlock = (failure) =>
  failure ? ["", "## The last attempt failed", "", "Its changes are still in this worktree. Fix them so the check below passes.", "", "```", failure, "```"].join("\n") : "";

export const stage = (name, steps) => ({ kind: "stage", name, steps: [].concat(steps) });

/**
 * Runs `steps` once per item of `key`, as `as`, each in a fresh worktree named `<worktree>-<id>` when `worktree` is set.
 * A stop with `keep` or an error keeps the worktree. Writes one runs.jsonl line per item: `line(item)`, every value
 * the steps gave, and the outcome, which is `done` when no step stops. The lines are given as `gives`.
 */
export const each = (key, { as, worktree, line, done, gives }, steps) => ({ kind: "each", key, as, worktree, line, done, gives, steps });

/** Reruns `steps` up to `times` when the last one stops, passing its stop's detail to the group as `failure`. */
export const retry = (times, steps) => ({ kind: "retry", times, steps });

/** A runner harness. Throws at load time when a job needs something no earlier job gives and no param supplies. */
export function harness(name, def) {
  const h = { kind: "harness", name, params: [], ...def };
  const errors = checkHarness(h);
  if (errors.length) throw new Error(`harness ${name}:\n${errors.map((e) => `  ${e}`).join("\n")}`);
  return h;
}

/** Every gap in a harness: needs nothing supplies, a value given twice, an each over a list nothing gives. */
export function checkHarness(h) {
  const errors = [];
  const ids = new Set();
  const walk = (steps, have, where) => {
    for (const s of steps) {
      if (s.kind === "stage") walk(s.steps, have, s.name);
      else if (s.kind === "retry") {
        const inner = new Set([...have, "failure", "attempt"]);
        walk(s.steps, inner, `${where} retry`);
        for (const g of inner) if (g !== "failure" && g !== "attempt") have.add(g);
      } else if (s.kind === "each") {
        if (!have.has(s.key)) errors.push(`${where}: each runs over "${s.key}", which nothing before it gives`);
        if (s.worktree) for (const n of ["repo", "base"]) if (!have.has(n)) errors.push(`${where}: each makes worktrees, which needs "${n}"`);
        walk(s.steps, new Set([...have, s.as, ...(s.worktree ? ["branch", "worktree"] : [])]), `${where} each ${s.key}`);
        if (s.gives) have.add(s.gives);
      } else {
        if (ids.has(s.id)) errors.push(`${where}: job ${s.id} appears twice`);
        ids.add(s.id);
        for (const n of s.needs) if (!have.has(n)) errors.push(`${where}: ${s.id} needs "${n}", which no earlier job gives and no param supplies`);
        if (have.has(s.gives)) errors.push(`${where}: ${s.id} gives "${s.gives}", which is already given`);
        have.add(s.gives);
      }
    }
  };
  walk(h.stages, new Set([...BUILT_IN_PARAMS, ...h.params]), "");
  return errors;
}

/** The harness as plain data: stages, jobs with their why, needs, gives, effects and sessions. For env-map and help. */
export function describeHarness(h) {
  const step = (s) => {
    if (s.kind === "job") {
      const { id, why, needs, gives, effects, brief: b, session } = s;
      return { job: id, why, needs, gives, effects, ...(b ? { brief: `briefs/${b}.md`, session } : {}) };
    }
    if (s.kind === "each") return { each: s.key, as: s.as, worktree: Boolean(s.worktree), gives: s.gives, done: s.done, steps: s.steps.map(step) };
    if (s.kind === "retry") return { retry: s.times, steps: s.steps.map(step) };
    return { stage: s.name, steps: s.steps.map(step) };
  };
  return { harness: h.name, why: h.why, params: [...BUILT_IN_PARAMS, ...h.params], stages: h.stages.map(step) };
}

const topJobs = (h) => h.stages.flatMap((s) => s.steps.filter((x) => x.kind === "job"));
const allJobs = (steps) => steps.flatMap((s) => (s.kind === "job" ? [s] : allJobs(s.steps)));
const findTop = (h, name, flag) => {
  const found = topJobs(h).find((j) => j.id === name || j.id === `${h.name}.${name}`);
  if (!found) throw new Error(`${flag} ${name}: not a job outside each; one of ${topJobs(h).map((j) => j.id).join(", ")}`);
  return found;
};

/** Which top-level jobs load their record instead of running, for `--from`; a job with record:false runs when a running job needs it. */
function loadPlan(h, from) {
  if (!from) return { load: new Set(), skip: new Set() };
  const tops = topJobs(h);
  const start = tops.indexOf(findTop(h, from, "--from"));
  const before = tops.slice(0, start);
  const running = allJobs(h.stages).filter((j) => !before.includes(j));
  const needed = new Set(running.flatMap((j) => j.needs));
  const load = new Set(before.filter((j) => j.record).map((j) => j.id));
  const skip = new Set(before.filter((j) => !j.record && !needed.has(j.gives)).map((j) => j.id));
  return { load, skip };
}

const only = (scope, names) => Object.fromEntries(names.map((n) => [n, scope[n]]));

/**
 * Runs a harness: `prepare(opts, io)` gives the config and the params; then each stage in order. Each top-level
 * job's value is saved as <round>/<gives>.json, and summary.md is rewritten after each job and each item.
 */
export async function runHarness(h, opts, io = realIo()) {
  const repo = opts.repo;
  const { cfg, ...params } = await h.prepare(opts, io);
  for (const p of h.params) if (!(p in params)) throw new Error(`${h.name}: prepare gave no "${p}"`);
  const round = opts.round ?? nextRound(opts.out ?? path.join(repo, ".groundwork", "rounds", h.name));
  const rec = roundRecords(repo, h.name, round, opts.out);
  const untilId = opts.until ? findTop(h, opts.until, "--until").id : null;
  const { load, skip } = loadPlan(h, opts.from);
  const scope = { ...params, repo, round };
  const env = { io, cfg, rec, round, keep: Boolean(opts.keep) };
  let stopped = null;
  let until = null;
  const save = (s, value) => fs.writeFileSync(rec.file(`${s.gives}.json`), JSON.stringify(value, null, 2) + "\n");
  const writeSummary = () => h.summary && rec.write("summary.md", h.summary(scope, env));
  const result = () => ({ roundDir: rec.dir, stopped, until, ...scope });

  async function runSteps(steps, sc, stepEnv, line) {
    for (const s of steps) {
      if (s.kind === "each") {
        await runEach(s, sc, stepEnv);
        continue;
      }
      if (s.kind === "retry") {
        let failure = null;
        for (let attempt = 1; ; attempt++) {
          const r = await runSteps(s.steps, Object.assign(sc, { failure, attempt }), stepEnv, line);
          if (line) line.attempts = attempt;
          if (!isStop(r)) break;
          if (r.by !== s.steps.at(-1).id || attempt >= s.times) return r;
          failure = r.detail ?? r.outcome;
        }
        continue;
      }
      if (!line && skip.has(s.id)) continue;
      if (!line && load.has(s.id)) {
        const file = rec.file(`${s.gives}.json`);
        if (!fs.existsSync(file)) throw new Error(`--from ${opts.from} needs ${file} from an earlier run of round ${round}`);
        sc[s.gives] = JSON.parse(fs.readFileSync(file, "utf8"));
        continue;
      }
      const v = await s.run({ ...stepEnv, branch: sc.branch, attempt: sc.attempt }, only(sc, s.needs));
      if (isStop(v)) {
        if (v.value !== undefined) sc[s.gives] = v.value;
        if (line && v.value !== undefined) line[s.gives] = v.value;
        if (!line && v.value !== undefined && s.record) save(s, v.value);
        return Object.assign(v, { by: s.id });
      }
      sc[s.gives] = v;
      if (line) line[s.gives] = v;
      else {
        if (s.record) save(s, v);
        writeSummary();
        if (s.id === untilId) return Object.assign(stop("until"), { by: s.id });
      }
    }
    return null;
  }

  async function runEach(s, sc, stepEnv) {
    const lines = (sc[s.gives ?? `${s.key}-runs`] = []);
    const wts = s.worktree ? worktrees(io, sc.repo, cfg, sc.base) : null;
    for (const item of sc[s.key]) {
      const inner = { ...sc, [s.as]: item };
      const line = { ts: io.now().toISOString(), round, ...s.line?.(item) };
      let keep = false;
      try {
        if (wts) {
          inner.branch = line.branch = await wts.freshName(`${s.worktree}-${item.id}`);
          inner.worktree = line.worktree = await wts.create(inner.branch);
        }
        const r = await runSteps(s.steps, inner, stepEnv, line);
        line.outcome = isStop(r) ? r.outcome : s.done;
        keep = isStop(r) && r.keep;
        if (r?.error) line.error = r.error;
      } catch (err) {
        line.outcome = "error";
        line.error = err.message;
        keep = true;
      }
      line.finished = io.now().toISOString();
      if (inner.worktree && !keep && !env.keep) await wts.remove(inner.branch).catch((e) => (line.cleanupError = e.message));
      lines.push(line);
      rec.append(line);
      writeSummary();
      io.log(`${round}: ${item.id} ${line.outcome}${line.pr ? ` ${line.pr}` : ""}`);
    }
  }

  try {
    for (const st of h.stages) {
      const deferred = [];
      try {
        const r = await runSteps(st.steps, scope, { ...env, defer: (fn) => deferred.push(fn) }, null);
        if (isStop(r)) {
          if (r.outcome === "until") until = r.by;
          else stopped = { by: r.by, outcome: r.outcome };
          io.log(`${round}: stopping after ${r.by}${r.outcome === "until" ? "" : ` (${r.outcome})`}`);
          return result();
        }
      } finally {
        if (!env.keep) for (const fn of deferred.reverse()) await fn().catch((e) => io.log(e.message));
      }
    }
    return result();
  } finally {
    writeSummary();
  }
}

/** The help text, from the harness itself: its jobs for --from and --until, and its own list flag. */
export function harnessHelp(h, { usage, list }) {
  const ids = topJobs(h).map((j) => j.id.replace(`${h.name}.`, "")).join(", ");
  const flags = [
    ["--repo", "the repo's main checkout (default: the one holding the current directory)"],
    ["--round", "the round's name (default: round-N, one past the highest)"],
    ["--out", `where rounds are written (default: <repo>/.groundwork/rounds/${h.name})`],
    ["--base", "the ref the round builds on (default: from the config)"],
    ["--from", `reuse this round's records of every job before this one: ${ids}`],
    ["--until", "stop after this job"],
    [list.flag, list.does],
    ["--keep", "keep every worktree"],
  ];
  return [
    `groundwork ${h.name}: ${usage}`,
    "",
    `  node ${h.name}.rh.mjs [--repo <main checkout>] [--round <name>] [--out <dir>] [--base <ref>]`,
    `         [--from <job>] [--until <job>] [${list.flag} <id,id>] [--keep]`,
    "",
    ...flags.map(([f, does]) => `  ${f.padEnd(11)}${does}`),
  ].join("\n");
}

/** Runs the harness when its file is the program. */
export function harnessCli(moduleUrl, h, { usage, list }) {
  runMain(h.name, moduleUrl, async (argv) => {
    const opts = parseArgs(argv, { lists: [list.flag] });
    if (opts.help) {
      console.log(harnessHelp(h, { usage, list }));
      return 0;
    }
    opts.repo = mainCheckout(opts.repo ?? process.cwd());
    const r = await runHarness(h, opts);
    const ended = r.stopped ? `stopped at ${r.stopped.by} (${r.stopped.outcome})` : r.until ? `ran until ${r.until}` : "done";
    console.log(`${h.name}: ${ended}; summary ${path.join(r.roundDir, "summary.md")}`);
    return (r.outcomes ?? []).some((o) => o.outcome === "error") ? 1 : 0;
  });
}

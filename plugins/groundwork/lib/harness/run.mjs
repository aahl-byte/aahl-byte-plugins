// Runs a harness: its stages in order, each item in its own worktree, with records, --from and --until.
import fs from "node:fs";
import path from "node:path";
import { isStop, stop } from "./declare.mjs";
import { allJobs, findTop, topJobs } from "./check.mjs";
import { nextRound, realIo, roundRecords, worktrees } from "../rh.mjs";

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


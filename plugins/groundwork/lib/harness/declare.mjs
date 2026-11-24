// Declares jobs and composes them: job, sessionJob, stage, each, retry, stop and harness.
import { checkHarness } from "./check.mjs";
import { checkedSession, pick } from "../sessions.mjs";
import { brief, gateEnv, settingsSpec } from "../rh.mjs";

/** The kinds a job's `effects` may name, as `kind:target`, e.g. `gh:pr-create` or `appends:.groundwork/observations/cleanup.jsonl`. */
export const EFFECT_KINDS = ["git", "gh", "worktree", "runs", "writes", "appends"];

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


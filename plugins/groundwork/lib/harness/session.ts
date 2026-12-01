// One headless session for a job: its brief, its settings, its schema, and one fresh retry when code rejects the answer.
import { checkedSession, sessionSummary } from "../sessions.ts";
import { MINUTE, brief, gateEnv } from "../rh.ts";
import type { AskSpec, Asked, JobMeta, Rh, SessionSettings, SessionSpec } from "../types.ts";

/** The fields of a session spec its settings decide; settings with no role and no tools give a session no tools. */
const settingsSpec = (s: SessionSettings) => ({
  ...(s.role ? { role: s.role } : { tools: s.tools ?? [] }),
  model: s.model,
  effort: s.effort,
  timeoutMs: s.timeoutMin * MINUTE,
});

/**
 * Runs the session a job's `meta` declares: `meta.brief`, on `meta.session` settings that the config's
 * sessions["<meta.id>"] overrides. `prompt` is added after the brief. With `accept`, a rejected answer gets one
 * fresh session told why, and a second rejection throws. Returns `{ answer, session }`.
 */
export async function askSession<T>(rh: Rh, meta: JobMeta, { schema, prompt = "", cwd, log, base, addDirs = [], accept }: AskSpec<T>): Promise<Asked<T>> {
  const { session, brief: briefName } = meta;
  if (!session || !briefName) throw new Error(`${meta.id} declares no session or brief in its meta`);
  const settings: SessionSettings = { ...session, ...rh.cfg.sessions?.[meta.id] };
  const kind = meta.id.split(".").at(-1) ?? meta.id;
  const spec: SessionSpec = {
    kind,
    cwd,
    ...settingsSpec(settings),
    schema,
    addDirs: [rh.rec.dir, ...addDirs],
    ...(base ? { env: gateEnv(rh.cfg, base) } : {}),
    prompt: [brief(briefName, rh.briefs), prompt].filter(Boolean).join("\n"),
    logFile: rh.rec.sessionLog(log ?? kind),
  };
  rh.log(`${kind} session (${settings.model}, ${settings.effort})`);
  if (!accept) {
    const s = await rh.io.session(spec);
    const summary = sessionSummary(s, spec.logFile);
    return { answer: (s.structured as T) ?? null, session: summary, attempts: [summary] };
  }
  const attempts = 2;
  const r = await checkedSession(rh.io, spec, accept, attempts);
  if (!r.ok) throw new Error(`${meta.id} is invalid after ${attempts} sessions: ${r.errors.slice(0, 5).join("; ")}`);
  return { answer: r.value, session: r.tried.at(-1)!, attempts: r.tried };
}

// Checks a harness for gaps at load time, and describes it as data for env-map and help.
/** Every harness takes these, besides its own params. */
export const BUILT_IN_PARAMS = ["repo", "round"];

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

export const topJobs = (h) => h.stages.flatMap((s) => s.steps.filter((x) => x.kind === "job"));
export const allJobs = (steps) => steps.flatMap((s) => (s.kind === "job" ? [s] : allJobs(s.steps)));
export const findTop = (h, name, flag) => {
  const found = topJobs(h).find((j) => j.id === name || j.id === `${h.name}.${name}`);
  if (!found) throw new Error(`${flag} ${name}: not a job outside each; one of ${topJobs(h).map((j) => j.id).join(", ")}`);
  return found;
};


// Groups the pending misses into mistake classes, each with the strongest fix that would stop it.
import { schema } from "../../lib/rh.ts";
import type { JobMeta, Rh, SessionSummary } from "../../lib/types.ts";
import type { Classes, Observation } from "../../lib/tune/types.ts";

export const meta = {
  id: "tune.classify",
  why: "Decides which misses share a cause and which kind of fix stops each class.",
  effects: ["writes:<round>/pending.json"],
  brief: "tune-classify",
  session: { tools: ["Read", "Grep", "Glob"], model: "sonnet", effort: "high", timeoutMin: 60 },
} satisfies JobMeta;

/** The classify schema for one round: the observation keys pinned, so a class can only cite misses that exist. */
export function classifySchema(keys: string[]) {
  const s = schema("classes");
  const cls = s.properties.classes.items.properties;
  cls.observations.items = { enum: keys };
  cls.fixture = { anyOf: [{ enum: keys }, { type: "null" }], description: cls.fixture.description };
  s.properties.skipped.items.properties.key = { enum: keys };
  return s;
}

/**
 * Every problem with a classify answer: each key used once, classes big enough, a fixture drawn from its own class.
 * A class is big enough when its misses' occurrences reach `repeats`; a miss with no count happened once.
 */
export function checkClasses(answer: Partial<Classes>, keys: string[], repeats: number, occurrences: Map<string, number> = new Map()): string[] {
  const errors: string[] = [];
  const known = new Set(keys);
  const usedBy = new Map<string, string>();
  const use = (key: string, where: string) => {
    if (!known.has(key)) errors.push(`${where}: ${key} is not an observation this round`);
    else if (usedBy.has(key)) errors.push(`${where}: ${key} is already in ${usedBy.get(key)}`);
    else usedBy.set(key, where);
  };
  const ids = new Set<string>();
  for (const c of answer.classes ?? []) {
    const where = `class ${c.id}`;
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(c.id ?? "")) errors.push(`${where}: the id must be kebab-case`);
    if (ids.has(c.id)) errors.push(`${where}: the id is used twice`);
    ids.add(c.id);
    const own = c.observations ?? [];
    const seen = own.reduce((n, k) => n + (occurrences.get(k) ?? 1), 0);
    if (seen < repeats) errors.push(`${where}: its misses happened ${seen} times, and a class needs at least ${repeats}`);
    own.forEach((k) => use(k, where));
    if (c.fix?.kind === "tool") {
      if (c.fixture !== null) errors.push(`${where}: a tool class has no fixture, so set fixture to null`);
    } else if (!c.fixture || !own.includes(c.fixture)) errors.push(`${where}: the fixture must be one of the class's own observations`);
  }
  for (const s of answer.skipped ?? []) use(s.key, "skipped");
  for (const k of keys) if (!usedBy.has(k)) errors.push(`${k} is in no class and is not skipped`);
  return errors;
}

/** Groups the pending misses into classes; returns the accepted answer and its session. */
export async function classify(
  rh: Pick<Rh, "rec" | "session">,
  { pending, repo, repeats }: { pending: Observation[]; repo: string; repeats: number }
): Promise<Classes & { session: SessionSummary }> {
  const keys = pending.map((o) => o.key);
  rh.rec.write("pending.json", pending);
  const { answer, session } = await rh.session<Classes>(meta, {
    cwd: repo,
    schema: classifySchema(keys),
    prompt: [
      "## This round",
      "",
      `The round folder is ${rh.rec.dir}; the observations are ${rh.rec.file("pending.json")}, ${pending.length} of them.`,
      `A class needs at least ${repeats} occurrences: each miss counts its \`occurrences\`, or 1. Return the classes as structured output.`,
    ].join("\n"),
    accept(a) {
      const errors = checkClasses(a as Partial<Classes>, keys, repeats, occurrencesOf(pending));
      return errors.length ? { errors } : { value: a as Classes };
    },
  });
  return { ...answer, session };
}

/** Each miss's occurrence count, for the misses that carry one. */
export const occurrencesOf = (pending: Observation[]): Map<string, number> => new Map(pending.filter((o) => o.occurrences).map((o) => [o.key, o.occurrences!]));

// Groups the pending misses into mistake classes, each with the strongest fix that would stop it.
import fs from "node:fs";
import path from "node:path";
import { sessionJob } from "../../lib/harness.mjs";
import { PLUGIN } from "../../lib/rh.mjs";

export const meta = {
  id: "tune.classify",
  why: "Decides which misses share a cause and which kind of fix stops each class.",
  needs: ["pending", "repo", "round"],
  gives: "classes",
  effects: [],
  brief: "tune-classify",
  session: { tools: ["Read", "Grep", "Glob"], model: "sonnet", effort: "high", timeoutMin: 60 },
};

const { $schema, title, description, ...CLASSES } = JSON.parse(fs.readFileSync(path.join(PLUGIN, "schemas", "classes.schema.json"), "utf8"));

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

const repeatsOf = (cfg) => cfg.observe?.repeatsBeforeConvert ?? 2;

export default sessionJob({
  ...meta,
  schema: ({ pending }) => classifySchema(pending.map((o) => o.key)),
  prompt: ({ pending }, { rec, cfg }) =>
    [
      "## This round",
      "",
      `The round folder is ${rec.dir}; the observations are ${rec.file("pending.json")}, ${pending.length} of them.`,
      `A class needs at least ${repeatsOf(cfg)} observations. Return the classes as structured output.`,
    ].join("\n"),
  accept(answer, { pending }, { cfg }) {
    const errors = checkClasses(answer, pending.map((o) => o.key), repeatsOf(cfg));
    return errors.length ? { errors } : { value: answer };
  },
  result: (answer, { round }, env, session) => ({ ...answer, round, session }),
});

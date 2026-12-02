// Groups the misses from every repo into mistake classes and names each class's owner: the repo, the pipeline, or
// groundwork and agent-tools.
import { classifySchema, checkClasses, occurrencesOf } from "../tune/classify.ts";
import { FLEET } from "../../lib/fleet/store.ts";
import type { JobMeta, Rh, SessionSummary } from "../../lib/types.ts";
import type { Observation } from "../../lib/tune/types.ts";
import type { FleetClass, FleetClasses, FleetProject } from "../../lib/fleet/types.ts";

export const meta = {
  id: "fleet.classify",
  why: "Decides which misses share a cause across repos and who owns that cause, so a pipeline flaw is fixed once.",
  effects: ["writes:<round>/pending.json"],
  brief: "fleet-classify",
  session: { tools: ["Read", "Grep", "Glob"], model: "fable", effort: "high", timeoutMin: 90 },
} satisfies JobMeta;

/** Tune's classify schema with each class's owner and the site its misses share. */
export function fleetClassifySchema(keys: string[]) {
  const s = classifySchema(keys);
  const item = s.properties.classes.items;
  item.properties.owner = { enum: ["repo", "devpipe", "groundwork"], description: "who fixes the cause" };
  item.properties.site = {
    type: ["string", "null"],
    description: "devpipe: the brief path, or stage/agent, every miss's ref.origin shares; groundwork: the tool, gate step or rule every miss names; repo: null",
  };
  item.required = [...item.required, "owner", "site"];
  return s;
}

/** Whether a miss came from the pipeline site: its origin's brief, or its stage/agent. */
const fromSite = (o: Observation, site: string): boolean => {
  const origin = o.ref?.origin;
  return Boolean(origin && (origin.brief === site || `${origin.stage}/${origin.agent}` === site));
};

/** Whether a miss names the groundwork or agent-tools site: the tool it used or asked for, or the gate rule it broke. */
const namesSite = (o: Observation, site: string): boolean => o.tool === site || o.rule === site || o.ref?.origin?.tool === site;

/**
 * Every problem with the owners: a repo class must come from one repo; a devpipe class names the origin every miss
 * that has one shares; a groundwork class names the tool or rule every miss names.
 */
export function checkOwners(classes: FleetClass[], pending: Observation[]): string[] {
  const byKey = new Map(pending.map((o) => [o.key, o]));
  const errors: string[] = [];
  for (const c of classes) {
    const where = `class ${c.id}`;
    const misses = (c.observations ?? []).map((k) => byKey.get(k)).filter((o): o is Observation => Boolean(o));
    const projects = [...new Set(misses.map((o) => o.project))];
    if (c.owner === "repo") {
      if (projects.length > 1) errors.push(`${where}: its misses come from ${projects.join(", ")}, so no one repo owns it; its owner is devpipe or groundwork`);
      if (projects.includes(FLEET)) errors.push(`${where}: the fleet store's misses belong to no repo; its owner is devpipe or groundwork`);
      continue;
    }
    if (!c.site) {
      errors.push(`${where}: a ${c.owner} class names in site what its misses share`);
      continue;
    }
    if (c.owner === "devpipe") {
      const withOrigin = misses.filter((o) => o.ref?.origin);
      const off = withOrigin.filter((o) => !fromSite(o, c.site!)).map((o) => o.key);
      if (!withOrigin.length) errors.push(`${where}: none of its misses has a ref.origin, so nothing shows the pipeline made them`);
      else if (off.length) errors.push(`${where}: ${off.join(", ")} came from elsewhere than ${c.site}`);
    }
    if (c.owner === "groundwork") {
      const off = misses.filter((o) => !namesSite(o, c.site!)).map((o) => o.key);
      if (off.length) errors.push(`${where}: ${off.join(", ")} name no tool or rule ${c.site}`);
    }
  }
  return errors;
}

/** Groups the misses into classes with owners; returns the accepted answer and its session. */
export async function classifyFleet(
  rh: Pick<Rh, "rec" | "session">,
  { pending, projects, repeats, cwd, addDirs }: { pending: Observation[]; projects: FleetProject[]; repeats: number; cwd: string; addDirs: string[] }
): Promise<FleetClasses & { session: SessionSummary }> {
  const keys = pending.map((o) => o.key);
  rh.rec.write("pending.json", pending);
  const { answer, session } = await rh.session<FleetClasses>(meta, {
    cwd,
    addDirs,
    schema: fleetClassifySchema(keys),
    prompt: [
      "## This round",
      "",
      `The round folder is ${rh.rec.dir}; the observations are ${rh.rec.file("pending.json")}, ${pending.length} of them.`,
      `Each names its project. The projects: ${projects.map((p) => `${p.key} (${p.checkout})`).join(", ")}; "${FLEET}" holds the pipeline's own misses.`,
      `The pipeline's repo is ${cwd}. A class needs at least ${repeats} occurrences: each miss counts its \`occurrences\`, or 1. Return the classes as structured output.`,
    ].join("\n"),
    accept(a) {
      const answer = a as FleetClasses;
      const errors = [...checkClasses(answer, keys, repeats, occurrencesOf(pending)), ...checkOwners(answer.classes ?? [], pending)];
      return errors.length ? { errors } : { value: answer };
    },
  });
  return { ...answer, session };
}

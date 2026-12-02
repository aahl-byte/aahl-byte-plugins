// Reads the pipeline's registry: every repo it runs on, by groundwork store key and main checkout.
import { MINUTE, must } from "../../lib/rh.ts";
import type { JobMeta, Rh } from "../../lib/types.ts";
import type { FleetProject } from "../../lib/fleet/types.ts";

export const meta = {
  id: "fleet.projects",
  why: "Takes the list of repos from the pipeline that runs them, so groundwork never guesses which stores belong to it.",
  effects: ["runs:<fleet projects command>"],
} satisfies JobMeta;

/** The registry's projects. Throws when the command fails or prints anything but {"projects": [{key, checkout}]}. */
export async function readRegistry(rh: Pick<Rh, "io">, argv: string[]): Promise<FleetProject[]> {
  const [program, ...args] = argv;
  const out = (await must(rh.io, program, args, { timeoutMs: MINUTE }, `the registry command ${argv.join(" ")}`)).stdout;
  let parsed: { projects?: unknown };
  try {
    parsed = JSON.parse(out);
  } catch {
    throw new Error(`the registry command ${argv.join(" ")} printed no JSON`);
  }
  const projects = parsed.projects;
  const ok = Array.isArray(projects) && projects.every((p) => typeof p?.key === "string" && typeof p?.checkout === "string");
  if (!ok) throw new Error(`the registry command ${argv.join(" ")} must print {"projects": [{"key", "checkout"}]}`);
  return projects as FleetProject[];
}

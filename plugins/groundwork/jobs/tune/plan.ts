// Starts each class's run line.
import type { JobMeta } from "../../lib/types.ts";
import type { MistakeClass, TuneLine } from "../../lib/tune/types.ts";

export const meta = {
  id: "tune.plan",
  why: "Names the class and the misses it used on its run line, so the next round skips misses a shipped class used.",
  effects: [],
} satisfies JobMeta;

/** A class's fields on its runs.jsonl line. */
export const line = (cls: MistakeClass): TuneLine => ({ class: cls.id, fix: cls.fix.kind, observations: cls.observations });

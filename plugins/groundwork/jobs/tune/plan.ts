// Chooses which classes this round builds.
import type { JobMeta } from "../../lib/types.ts";
import type { Classes, MistakeClass, TuneLine } from "../../lib/tune/types.ts";

export const meta = {
  id: "tune.plan",
  why: "Narrows the classes to the ones asked for, in the order asked, or keeps them all.",
  effects: [],
} satisfies JobMeta;

/** Every class, or only the ids in `only`, in that order. */
export function planClasses({ classes, only }: { classes: Classes; only: string[] }): MistakeClass[] {
  if (!only?.length) return classes.classes;
  return only.map((id) => {
    const found = classes.classes.find((c) => c.id === id);
    if (!found) throw new Error(`${id} is not a class in this round`);
    return found;
  });
}

/** A class's fields on its runs.jsonl line; `observations` lets the next round skip misses a shipped class used. */
export const line = (cls: MistakeClass): TuneLine => ({ class: cls.id, fix: cls.fix.kind, observations: cls.observations });

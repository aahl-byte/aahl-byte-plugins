// Chooses which classes this round builds.
import { job } from "../../lib/harness.mjs";

export const meta = {
  id: "tune.plan",
  why: "Narrows the classes to the ones asked for, in the order asked, or keeps them all.",
  needs: ["classes", "only"],
  gives: "plan",
  effects: [],
};

export default job({
  ...meta,
  async run(env, { classes, only }) {
    if (!only?.length) return classes.classes;
    return only.map((id) => {
      const found = classes.classes.find((c) => c.id === id);
      if (!found) throw new Error(`${id} is not a class in this round`);
      return found;
    });
  },
});

/** A class's fields on its runs.jsonl line; `observations` lets the next round skip misses a shipped class used. */
export const line = (cls) => ({ class: cls.id, fix: cls.fix.kind, observations: cls.observations });

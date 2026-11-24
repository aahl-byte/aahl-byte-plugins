// The tune harness's data: an observation, the classify session's classes, and what a build returns.
import type { Asked, Change, GateResult, RunLine } from "../types.ts";

/** One recorded miss, a line of .groundwork/observations/<source>.jsonl (schemas/observation.schema.json). */
export interface Observation {
  key: string;
  at: string;
  source: string;
  what: string;
  file?: string;
  line?: number;
  rule?: string;
  tool?: string;
  fix?: string;
  [more: string]: unknown;
}

export type FixKind = "architecture" | "type" | "lint" | "gate-rule" | "tool" | "test" | "prose";

/** A set of misses with one cause (schemas/classes.schema.json). */
export interface MistakeClass {
  id: string;
  summary: string;
  observations: string[];
  fix: { kind: FixKind; why: string; plan: string };
  fixture: string | null;
}

/** The classify session's answer, with the round it belongs to. */
export interface Classes {
  round: string;
  classes: MistakeClass[];
  skipped: { key: string; why: string }[];
  questions: { class?: string; question: string }[];
}

/** The build session's answer (schemas/build.schema.json). */
export interface BuildAnswer {
  class: string;
  outcome: "built" | "no-change" | "question";
  subject: string;
  changes: string[];
  proof: string;
  rules?: string[];
  question?: string;
  notes?: string;
}

/** A build session's answer and cost, and whether the worktree changed. */
export interface Built extends Asked<BuildAnswer> {
  changed: boolean;
}

/** Whether each rule failed its violation and passed clean code. */
export interface Proof {
  pass: boolean;
  rules: { id: string; pass: boolean }[];
  note?: string;
  detail?: string;
}

/** A class's line in .groundwork/rounds/tune/runs.jsonl: which class and misses, then each job's result. */
export interface TuneLine extends RunLine {
  class: string;
  fix: FixKind;
  observations: string[];
  build?: Built;
  prove?: Proof;
  gate?: GateResult;
  change?: Change;
  pr?: string;
}

/** A tune round's cache.json: each job's value, and each class's line by class id. */
export interface TuneCache {
  pending?: Observation[];
  classes?: Classes;
  plan?: MistakeClass[];
  items: Record<string, TuneLine>;
}

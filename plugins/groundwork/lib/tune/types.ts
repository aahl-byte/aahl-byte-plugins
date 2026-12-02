// The tune harness's data: an observation, the classify session's classes, and what a build returns.
import type { Change, Changed, GateResult, Merged, Review, RunLine } from "../types.ts";

/** One recorded miss, a line of the store's observations/<source>.jsonl (schemas/observation.schema.json). */
export interface Observation {
  key: string;
  at: string;
  source: "gate" | "todo" | "requests" | "reviews" | "transcripts" | "cleanup" | "audits";
  /** the project store it came from, set when the fleet round reads across stores */
  project?: string;
  what: string;
  branch?: string;
  sha?: string;
  file?: string;
  line?: number;
  rule?: string;
  tool?: string;
  fix?: string | null;
  evidence?: { kind: "command" | "screenshot" | "behavior"; detail: string };
  ref?: ObservationRef;
  /** how many times this one line's miss happened, such as an audit finding seen in several sessions; 1 when absent */
  occurrences?: number;
  /** the sessions it happened in */
  sessions?: string[];
  /** the last lines of the failing command's output, for a gate miss */
  outputTail?: string;
}

/** Which part of a pipeline made the miss: its stage, the agent and the brief it ran on, and the tool it used. */
export interface Origin {
  stage?: string;
  agent?: string;
  /** a path in the pipeline's repo, such as agents/devpipe-build.md */
  brief?: string;
  tool?: string;
}

/** Where the original record is: a todo, a ledger entry, a round's item or a session. */
export interface ObservationRef {
  origin?: Origin;
  todo?: string;
  ledger?: string;
  role?: string;
  round?: string;
  item?: string;
  pr?: string;
  session?: string;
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

/** The classify session's answer (schemas/classes.schema.json). */
export interface Classes {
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

/** Whether each rule failed its violation and passed clean code; a failed proof carries the failing rules' output. */
export type Proof =
  | { pass: true; rules: { id: string; pass: boolean }[]; note?: string }
  | { pass: false; rules: { id: string; pass: boolean }[]; detail: string };

/** A class's line in the store's rounds/tune/runs.jsonl: which class and misses, then each job's result. */
export interface TuneLine extends RunLine {
  class: string;
  fix: FixKind;
  observations: string[];
  build?: Changed<BuildAnswer>;
  prove?: Proof;
  gate?: GateResult;
  /** the category files copied into the store once the class's rules were proven */
  installed?: string[];
  change?: Change;
  /** each review of the class's PR, one per fix round */
  reviews?: Review[];
  merge?: Merged;
  /** the category files held in the store's rules-pending/ until the class's PR merges */
  held?: string[];
  /** the PR was closed unmerged, and its held rules dropped */
  closed?: boolean;
}

/** A tune round's cache.json: each job's value, and each class's line by class id. */
export interface TuneCache {
  pending?: Observation[];
  classes?: Classes;
  items: Record<string, TuneLine>;
}

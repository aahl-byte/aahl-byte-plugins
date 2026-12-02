// The test optimizer's shapes: candidates, a change session's answer, its proofs and measurements, and the report.
import type { SuiteName } from "../types.ts";

/** One thing to try: known flaky tests, a backlog line, or a profile finding with its fast-tests section. */
export interface Candidate {
  id: string;
  source: "flakes" | "backlog" | "profile";
  /** the fast-tests section, 1-6, when known */
  section: number | null;
  text: string;
}

/** A change to app code that should break what a test proves: `find` occurs exactly once in `file`. */
export interface Mutation {
  file: string;
  find: string;
  replace: string;
}

/** A test, by its file and its title or part of it. */
export interface TestRef {
  file: string;
  test: string;
}

/** A test the change added or altered, the mutation that breaks what it proves, and the tests that must catch it. */
export interface TouchedTest extends TestRef {
  kind: "new" | "rewritten" | "removed" | "merged" | "weakened";
  mutation: Mutation;
  catchers: TestRef[];
}

/** What a change session answers. */
export interface ChangeAnswer {
  outcome: "changed" | "proposal" | "nothing";
  /** speed is held to a measured saving; timeouts and flakes to not being slower */
  kind: "speed" | "timeouts" | "flakes";
  subject: string;
  summary: string;
  tests: TouchedTest[];
  proposal?: { summary: string; files: string[]; estimateSec: number };
  notes?: string;
}

/** One mutation proof: proven when a catcher failed under it, broken when the mutation or the run went wrong. */
export interface Proof {
  test: TestRef;
  kind: TouchedTest["kind"] | "audit";
  mutation: Mutation;
  result: "proven" | "unproven" | "broken";
  failedTest: string | null;
  detail: string;
}

/** One full run of the measured suites at one commit: their summed wall time, and what failed or was flaky. */
export interface Run {
  sha: string;
  wallMs: number;
  green: boolean;
  failed: { suite: SuiteName; test: string; file: string | null; message: string }[];
  flaky: { suite: SuiteName; test: string; file: string | null }[];
}

/** Interleaved runs of a baseline commit and a candidate commit, and what the keep rule made of them. */
export interface Measure {
  baseline: Run[];
  candidate: Run[];
  baselineMedianMs: number;
  candidateMedianMs: number;
  savedMs: number;
  /** half the spread of the baseline runs */
  noiseMs: number;
  keep: boolean;
  why: string;
}

/** An auditor's finding on a kept change, and what the mutation it asked for showed. */
export interface AuditFinding extends TestRef {
  problem: string;
  mutation?: Mutation;
  catchers?: TestRef[];
  proof?: Proof;
}

export interface ChangeRecord {
  candidate: Candidate;
  commit: string;
  subject: string;
  summary: string;
  kind: ChangeAnswer["kind"];
  savedMs: number;
  mutations: Proof[];
  auditorVerdict: "sound" | "fixed";
  rounds: number;
  measure: Measure;
}

export interface Dropped {
  candidate: Candidate;
  reason: string;
}

export interface Proposal {
  candidate: Candidate;
  summary: string;
  files: string[];
  estimateSec: number;
  /** measured in a throwaway worktree for the top few by estimate; null when only estimated */
  savedMs: number | null;
  patch: string | null;
}

export interface ConfigChange {
  key: string;
  change: string;
}

export interface Flake {
  suite: SuiteName;
  test: string;
  file: string | null;
  failure: string;
  /** runs it failed or retried in, of all the runs the round made */
  count: number;
  runs: number;
}

export interface OptimizeReport {
  suite: SuiteName;
  base: string;
  branch: string;
  outcome: "improved" | "nothing-worth-doing";
  before: { wallMs: number; runsMs: number[] };
  after: { wallMs: number; runsMs: number[] };
  changes: ChangeRecord[];
  dropped: Dropped[];
  proposals: Proposal[];
  configChanges: ConfigChange[];
  flakes: Flake[];
  next: { candidate: string; costMs: number | null } | null;
}

/** What a round keeps between resumes. */
export interface OptimizeCache {
  startedAt?: string;
  /** the branch's commit after the last kept change */
  head?: string;
  baseline?: Run[];
  candidates?: Candidate[];
  changes: ChangeRecord[];
  dropped: Dropped[];
  proposals: Proposal[];
  configChanges: ConfigChange[];
  /** every run the round made, for the flake report */
  runs: Run[];
  done: string[];
}

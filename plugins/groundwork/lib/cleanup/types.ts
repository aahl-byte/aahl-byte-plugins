// The cleanup harness's data: the report, the triage, a plan entry, and what the cleaner and evaluator return.
import type { Asked, Change, GateResult, RunLine, SessionSummary } from "../types.ts";

/** One leak the report found. */
export interface ReportItem {
  id: string;
  section: string;
  kind: string;
  title: string;
  files: string[];
  evidence: string[];
  fragment?: string;
  fix?: string;
  size: { files: number; lines: number };
}

/** lib/cleanup/report.mjs's report.json. */
export interface Report {
  version: number;
  head: string | null;
  sections: Record<string, { title: string; count: number }>;
  flagCounts: Record<string, number>;
  errors: unknown[];
  items: ReportItem[];
}

/** One item's judgment, as the triage session writes it. */
export interface Judgment {
  verdict: "real" | "pedantic";
  reason: string;
  plan?: string;
  question?: string;
  rank?: number;
}

/** triage.json: each report item judged, ranked real items first. */
export interface Triage {
  round?: string;
  head?: string | null;
  items: (Judgment & { id: string })[];
  session?: SessionSummary;
}

/** A real item to clean: its judgment and its report item. */
export interface PlanEntry extends Judgment {
  id: string;
  item: ReportItem;
}

/** The cleaner session's answer. */
export interface CleanAnswer {
  outcome: "changed" | "no-change";
  subject: string;
  changes: string[];
  behavior: string;
  flags?: string[];
  notes?: string;
}

/** A cleaner session's answer and cost, and whether the worktree changed. */
export interface Cleaned extends Asked<CleanAnswer> {
  changed: boolean;
}

export interface Finding {
  claim: string;
  evidence: { kind: "command" | "screenshot" | "behavior"; detail: string };
}

/** The evaluator session's answer. */
export interface VerdictAnswer {
  verdict: "PASS" | "FAIL";
  summary: string;
  findings: Finding[];
  checked: string[];
}

/** The evaluator's answer and cost, and its verdict once checked: a FAIL with no evidence is INVALID. */
export interface Evaluation extends Asked<VerdictAnswer> {
  verdict: "PASS" | "FAIL" | "INVALID";
}

/** An item's line in .groundwork/rounds/cleanup/runs.jsonl: which item, then each job's result. */
export interface CleanupLine extends RunLine {
  item: string;
  kind: string;
  title: string;
  size: ReportItem["size"];
  triage: Pick<Judgment, "verdict" | "reason" | "plan">;
  clean?: Cleaned;
  gate?: GateResult;
  change?: Change;
  pr?: string;
  evaluate?: Evaluation;
  merge?: { ok: boolean; error?: string };
}

/** A cleanup round's cache.json: each job's value, and each item's line by item id. */
export interface CleanupCache {
  report?: Report;
  triage?: Triage;
  plan?: PlanEntry[];
  items: Record<string, CleanupLine>;
}

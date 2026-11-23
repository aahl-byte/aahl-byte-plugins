#!/usr/bin/env node
// Skeleton. The cleanup runner harness, moving here from plugins/pstack/scripts/cleanup/round.mjs with
// its behaviour unchanged. Its stages and session settings below are round.mjs's own.
export const meta = {
  why: "Runs a cleanup round end to end with every git step in code, so sessions only edit files and each item gets a fresh cleaner and an independent evaluator.",
  layer: "verify",
  takes: ["run-cleanup-round"],
};

export const STAGES = [
  { stage: "report", by: "code", does: "report.mjs on a detached checkout of the cleanup base" },
  { stage: "triage", by: "session", brief: "briefs/cleanup-triage.md", tools: ["Read", "Grep", "Glob"], model: "opus", effort: "high",
    returns: "each item real or pedantic, with a reason and a plan" },
  { stage: "check", by: "code", does: "validate the triage against the report; an invalid one gets one fresh session" },
  { stage: "clean", by: "session", each: "real item", worktree: true, brief: "briefs/cleanup-clean.md", role: "cleanup", model: "opus", effort: "high",
    returns: "outcome, commit subject, changes, behaviour evidence, flags" },
  { stage: "gate", by: "code", does: "groundwork check on the worktree, then commit, push and open a PR into the cleanup branch" },
  { stage: "evaluate", by: "session", each: "PR", brief: "briefs/cleanup-evaluate.md", role: "verify", model: "fable", effort: "high",
    returns: "PASS, or FAIL with evidence" },
  { stage: "record", by: "code", does: "merge on PASS; one line per item in .groundwork/rounds/cleanup/runs.jsonl; evaluator findings become observations" },
];

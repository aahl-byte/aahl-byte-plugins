#!/usr/bin/env node
// Skeleton. The tune runner harness: turns each mistake class seen twice into a proven enforcer.
// Code runs every step and every git command; AI runs only the two session stages.
export const meta = {
  why: "Turns repeated agent mistakes into enforcers proven on the real violation, with every git step in code.",
  layer: "check",
  takes: [],
};

export const HELP = `groundwork tune: convert each mistake class seen twice into a proven enforcer

  groundwork tune [--dry-run] [--classes <id,id>]

  --dry-run   collect and classify only
  --classes   build only these classes from the last classify result, in this order

Writes .groundwork/rounds/tune/<round>/classes.json, one builds/<class>.json per class,
and one line per class to .groundwork/rounds/tune/runs.jsonl.`;

export const STAGES = [
  { stage: "collect", by: "code", does: "groundwork observe; exit when no class can reach observe.repeatsBeforeConvert" },
  { stage: "classify", by: "session", brief: "briefs/tune-classify.md", role: "tune-classify", model: "sonnet", effort: "high",
    returns: "schemas/classes.schema.json" },
  { stage: "check", by: "code", does: "validate the result against its schema; an invalid one gets one fresh session" },
  { stage: "build", by: "session", each: "class", worktree: true, brief: "briefs/tune-build.md", role: "tune-build", model: "opus", effort: "xhigh",
    returns: "schemas/build.schema.json" },
  { stage: "prove", by: "code", does: "groundwork rules prove for each new rule, then groundwork check on the worktree" },
  { stage: "ship", by: "code", does: "commit, push and open one PR per class; a failed proof gets one fresh build session, then is reported" },
  { stage: "record", by: "code", does: "one line per class in .groundwork/rounds/tune/runs.jsonl" },
];

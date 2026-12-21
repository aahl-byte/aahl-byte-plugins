// The gate steps groundwork computes from the change itself, each in its own file, keyed by the step's name.
import { specOwner, specWords } from "./spec-owner.ts";
import type { Change } from "../../diff.ts";
import type { CheckOptions, Failure } from "../check.ts";
import type { Config, GateStep } from "../../types.ts";
import { redGreen } from "./red-green.ts";
import { callers } from "./callers.ts";
import { relatedTest } from "./related-test.ts";
import { testTime } from "./test-time.ts";
import { testsKept } from "./tests-kept.ts";
import { testDb } from "./test-db.ts";
import { sections } from "./sections.ts";

/** What a change step reads: the checkout, its config, the change and the check's options. */
export interface StepContext {
  checkout: string;
  cfg: Config;
  change: Change;
  opts: CheckOptions;
}

/** The failures a step found, or why it had nothing to read. */
export type StepOutcome = Failure[] | { skipped: string };

export type ChangeStep = (ctx: StepContext) => Promise<StepOutcome>;

export const CHANGE_STEPS: Partial<Record<GateStep, ChangeStep>> = {
  redGreen,
  specOwner,
  specWords,
  relatedTest,
  callers,
  testTime,
  testsKept,
  testDb,
  sections,
};

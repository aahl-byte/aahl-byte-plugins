import { approvedStandings, currentRevision, statusOf, type Standings } from "../../sections/history.ts";
import { lockedSections } from "../../sections/locked.ts";
import { canonical, sameText, type Section } from "../../sections/parse.ts";
import { projectStoreVerdicts } from "../../sections/store.ts";
import type { SectionRecord, VerdictSource } from "../../sections/types.ts";
import type { Failure } from "../check.ts";
import type { StepContext, StepOutcome } from "./index.ts";

const FIX = "Undo the edit and propose the text with groundwork sections propose, or build the text the owner approved word for word. Only the owner approves a section.";
const ANSWER_WITHIN_MS = 15_000;

export const sections = (ctx: StepContext): Promise<StepOutcome> => sectionsAgainst(projectStoreVerdicts(ctx.checkout), ctx);

export async function sectionsAgainst(source: VerdictSource, { checkout, cfg, change, opts }: StepContext, answerWithinMs = ANSWER_WITHIN_MS): Promise<StepOutcome> {
  if (!cfg.sections) return { skipped: "the config has no sections part" };
  const before = lockedSections(checkout, cfg, { commit: change.base });
  const after = lockedSections(checkout, cfg, opts.staged ? "index" : "working tree");
  const { added, removed } = withoutMoves(missingFrom(before, after), missingFrom(after, before));
  const duplicates = newDuplicates(before, after).map((section) => refusal(section, "is the name of two sections; give each feature and scenario its own title"));
  if (!added.length && !removed.length) return duplicates;

  const answer = await readWithin(source, answerWithinMs);
  if ("unreachable" in answer) {
    const why = `can't be checked: the owner's verdicts could not be read from ${source.name} (${answer.unreachable})`;
    return [...added, ...removed].map((section) => ({ ...refusal(section, why), fix: `Make ${source.name} reachable and run the gate again; a changed section never passes without its verdict.` }));
  }
  const standings = approvedStandings(answer.records);
  const idsBefore = new Set(before.map((s) => s.id));
  const idsAfter = new Set(after.map((s) => s.id));
  return [
    ...added
      .filter((section) => !isApprovedText(standings, section))
      .map((section) => refusal(section, `${idsBefore.has(section.id) ? "is edited" : "is added"} without the owner's approval of this exact text: ${standingOf(answer.records, standings, section)}`)),
    ...removed
      .filter((section) => !idsAfter.has(section.id) && !isApprovedRemoval(standings, section, idsAfter) && !standings.isKeptUnderNewTitle(section.id, idsAfter))
      .map((section) => refusal(section, "is removed without the owner's approval")),
    ...duplicates,
  ];
}

const refusal = (section: Section, why: string): Failure => ({ rule: "sections", file: section.file, line: section.line, message: `"${section.id}" ${why}`, fix: FIX });

async function readWithin(source: VerdictSource, ms: number): Promise<{ records: SectionRecord[] } | { unreachable: string }> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer within ${ms / 1000} s`)), ms);
  });
  try {
    const records = await Promise.race([source.read(), late]);
    return Array.isArray(records) ? { records } : { unreachable: "its answer is not a list of sections" };
  } catch (e) {
    return { unreachable: (e as Error).message };
  } finally {
    clearTimeout(timer);
  }
}

const idAndText = (s: Section): string => `${s.id}\0${canonical(s.text)}`;
const scopeAndText = (s: Section): string => `${s.scope}\0${canonical(s.text)}`;

function missingFrom(known: Section[], sections: Section[]): Section[] {
  const keys = new Set(known.map(idAndText));
  return sections.filter((s) => !keys.has(idAndText(s)));
}

function withoutMoves(added: Section[], removed: Section[]): { added: Section[]; removed: Section[] } {
  const left = [...removed];
  const stillAdded = added.filter((section) => {
    const origin = left.findIndex((r) => scopeAndText(r) === scopeAndText(section));
    if (origin >= 0) left.splice(origin, 1);
    return origin < 0;
  });
  return { added: stillAdded, removed: left };
}

function isApprovedText(standings: Standings, { id, text }: Section): boolean {
  const approved = standings.of(id)?.text;
  return typeof approved === "string" && sameText(approved, text);
}

function isApprovedRemoval(standings: Standings, { id }: Section, idsAfter: Set<string>): boolean {
  const standing = standings.of(id);
  return standing?.text === null && (!standing.replacedBy || idsAfter.has(standing.replacedBy));
}

function standingOf(records: SectionRecord[], standings: Standings, { id, text }: Section): string {
  const record = records.find((r) => r.section === id);
  if (!record) return "it was never proposed";
  const current = currentRevision(record);
  const describe = (status: string) => (status === "waiting" ? "waiting for a verdict" : status);
  const proposed = record.revisions.findLast((r) => r.text !== null && sameText(r.text, text));
  if (proposed === current) return `it is ${describe(statusOf(current))}`;
  if (proposed) return "a later revision took its place";
  return standings.of(id) ? "it differs from the approved text" : `it differs from the proposed text, which is ${describe(statusOf(current))}`;
}

function newDuplicates(before: Section[], after: Section[]): Section[] {
  const count = (sections: Section[], id: string) => sections.filter((s) => s.id === id).length;
  const repeated = after.filter((s, i) => after.findIndex((other) => other.id === s.id) !== i);
  return repeated.filter((s) => count(after, s.id) > Math.max(1, count(before, s.id)));
}

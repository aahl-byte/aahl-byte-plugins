import { canonical, sameText } from "./parse.ts";
import type { Revision, SectionRecord, Status } from "./types.ts";

export interface Standing {
  text: string | null;
  replacedBy?: string;
}

export const currentRevision = (record: SectionRecord): Revision => record.revisions.at(-1)!;

export const statusOf = (revision: Revision): Status => revision.judgement?.verdict ?? "waiting";

export const lastJudged = (record: SectionRecord): Revision | null => record.revisions.findLast((r) => r.judgement && !r.judgement.repeatsDenied) ?? null;

export const sameProposedText = (a: string | null, b: string | null): boolean => (a === null || b === null ? a === b : sameText(a, b));

const approvedRevision = (record: SectionRecord): Revision | undefined => record.revisions.findLast((r) => r.judgement?.verdict === "approved");

export function approvedStandings(records: SectionRecord[]): Map<string, Standing> {
  const approvals = records
    .flatMap((record) => {
      const approved = approvedRevision(record);
      return approved ? [{ section: record.section, text: approved.text, replaces: approved.replaces, at: approved.judgement!.at }] : [];
    })
    .sort((a, b) => a.at.localeCompare(b.at));
  const standings = new Map<string, Standing>();
  for (const { section, text, replaces } of approvals) {
    standings.set(section, { text });
    if (replaces) standings.set(replaces, { text: null, replacedBy: section });
  }
  return standings;
}

export function isDeniedText(records: SectionRecord[], { section, scope, text }: Pick<SectionRecord, "section" | "scope"> & { text: string | null }): boolean {
  const judgedAlike = records
    .filter((record) => (text === null ? record.section === section : record.scope === scope))
    .flatMap((record) => record.revisions)
    .filter((r) => r.judgement && (r.text === null || text === null ? r.text === text : canonical(r.text) === canonical(text)))
    .sort((a, b) => a.judgement!.at.localeCompare(b.judgement!.at));
  return judgedAlike.at(-1)?.judgement!.verdict === "denied";
}

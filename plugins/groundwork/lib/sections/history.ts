import { canonical, isDescription, keyUnderTitle, nameKey, sameText } from "./parse.ts";
import type { Revision, SectionRecord, Status } from "./types.ts";

export interface Standing {
  text: string | null;
  replacedBy?: string;
}

export interface Standings {
  of(section: string): Standing | undefined;
  replacing(section: string): string | undefined;
  isKeptUnderNewTitle(section: string, present: Set<string>): boolean;
}

export const currentRevision = (record: SectionRecord): Revision => record.revisions.at(-1)!;

export const statusOf = (revision: Revision): Status => revision.judgement?.verdict ?? "waiting";

export const lastJudged = (record: SectionRecord): Revision | null => record.revisions.findLast((r) => r.judgement && !r.judgement.repeatsDenied) ?? null;

export const sameProposedText = (a: string | null, b: string | null): boolean => (a === null || b === null ? a === b : sameText(a, b));

const approvedRevision = (record: SectionRecord): Revision | undefined => record.revisions.findLast((r) => r.judgement?.verdict === "approved");

export function approvedStandings(records: SectionRecord[]): Standings {
  const approvals = records
    .flatMap((record) => {
      const approved = approvedRevision(record);
      return approved ? [{ section: record.section, text: approved.text, replaces: approved.replaces, at: approved.judgement!.at }] : [];
    })
    .sort((a, b) => a.at.localeCompare(b.at));
  const standings = new Map<string, Standing>();
  for (const { section, text, replaces } of approvals) {
    standings.set(nameKey(section), { text });
    if (replaces) standings.set(nameKey(replaces), { text: null, replacedBy: section });
  }
  const renames = approvals.flatMap(({ section, replaces }) => (replaces ? [{ from: replaces, to: section }] : []));
  const retitles = renames.filter(({ from }) => isDescription(from));
  for (const { from, to } of retitles) approveUnderNewTitle(standings, from, to);

  const inForce = ({ from, to }: { from: string; to: string }) => standings.get(nameKey(from))?.replacedBy === to;
  return {
    of: (section) => standings.get(nameKey(section)),
    replacing: (section) => renames.find((r) => r.to === section && inForce(r))?.from,
    isKeptUnderNewTitle: (section, present) => {
      const names = new Set([...present].map(nameKey));
      return retitles.filter(inForce).some(({ from, to }) => names.has(keyUnderTitle(section, from, to) ?? ""));
    },
  };
}

function approveUnderNewTitle(standings: Map<string, Standing>, from: string, to: string): void {
  for (const [key, { text }] of [...standings]) {
    const renamed = keyUnderTitle(key, from, to);
    if (renamed && text !== null && !standings.has(renamed)) standings.set(renamed, { text });
  }
}

export function isDeniedText(records: SectionRecord[], { section, scope, text }: Pick<SectionRecord, "section" | "scope"> & { text: string | null }): boolean {
  const judgedAlike = records
    .filter((record) => (text === null ? record.section === section : record.scope === scope))
    .flatMap((record) => record.revisions)
    .filter((r) => r.judgement && (r.text === null || text === null ? r.text === text : canonical(r.text) === canonical(text)))
    .sort((a, b) => a.judgement!.at.localeCompare(b.judgement!.at));
  return judgedAlike.at(-1)?.judgement!.verdict === "denied";
}

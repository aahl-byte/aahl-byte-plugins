import { approvedStandings, currentRevision, isDeniedText, lastJudged, sameProposedText, statusOf } from "./history.ts";
import { lockedSections, type Tree } from "./locked.ts";
import { sectionsOf, type Section } from "./parse.ts";
import { appendToLedger, readRecords } from "./store.ts";
import { VERDICTS, type Note, type ProposedSection, type SectionRecord, type SectionVerdict, type Status, type Verdict } from "./types.ts";
import type { Config } from "../types.ts";

export interface SectionView {
  section: string;
  file: string;
  proposal: string;
  status: Status;
  revision: number;
  text: string | null;
  inSpecs: string | null;
  approved: string | null;
  lastJudged: { revision: number; verdict: Verdict; text: string | null } | null;
  changedSinceReview: boolean;
  notes: Note[];
  replaces?: string;
  replacedText?: string;
}

export type Outcome = "waiting" | "unchanged" | "already waiting" | "denied" | "refused";

export interface ProposalResult {
  section: string;
  outcome: Outcome;
  why?: string;
}

export interface Draft {
  proposal: string;
  file: string;
  text: string;
  replaces?: string;
}

export function viewSections(records: SectionRecord[], specs: Section[], proposal?: string): SectionView[] {
  const standings = approvedStandings(records);
  const specText = new Map(specs.map((s) => [s.id, s.text]));
  return records
    .filter((record) => !proposal || currentRevision(record).proposal === proposal)
    .map((record): SectionView => {
      const { section, file, notes } = record;
      const current = currentRevision(record);
      const judged = lastJudged(record);
      return {
        section,
        file,
        proposal: current.proposal,
        status: statusOf(current),
        revision: current.revision,
        text: current.text,
        inSpecs: specText.get(section) ?? null,
        approved: standings.get(section)?.text ?? null,
        lastJudged: judged && { revision: judged.revision, verdict: judged.judgement!.verdict, text: judged.text },
        changedSinceReview: statusOf(current) === "waiting" && judged !== null,
        notes,
        ...(current.replaces ? { replaces: current.replaces, replacedText: current.replacedText } : {}),
      };
    });
}

export function propose(checkout: string, cfg: Config, specs: Tree, { proposal, file, text, replaces }: Draft): ProposalResult[] {
  const drafted = sectionsOf(file, text);
  if (!drafted.length) throw new Error(`the draft for ${file} holds no section; send a Feature with its scenarios, or the whole markdown file`);
  const repeated = drafted.find((section, i) => drafted.findIndex((other) => other.id === section.id) !== i);
  if (repeated) throw new Error(`the draft holds "${repeated.id}" twice; give each feature and scenario its own title`);
  const inSpecs = new Map(lockedSections(checkout, cfg, specs).map((s) => [s.id, s.text]));
  const added = drafted.filter((s) => !inSpecs.has(s.id));
  if (replaces && !inSpecs.has(replaces)) throw new Error(`"${replaces}" is not a section in the specs, so nothing can replace it`);
  if (replaces && added.length !== 1) throw new Error(`--replaces needs a draft with exactly one section the specs lack; this one has ${added.length}`);
  const replacedText = replaces && (approvedStandings(readRecords(checkout)).get(replaces)?.text ?? inSpecs.get(replaces));
  return recordProposal(
    checkout,
    proposal,
    drafted.map((s) => ({ section: s.id, scope: s.scope, file: s.file, text: s.text, inSpecs: inSpecs.get(s.id) ?? null, ...(replaces && s === added[0] ? { replaces, replacedText } : {}) })),
  );
}

export function proposeRemoval(checkout: string, cfg: Config, specs: Tree, proposal: string, section: string): ProposalResult[] {
  const found = lockedSections(checkout, cfg, specs).find((s) => s.id === section);
  if (!found) throw new Error(`"${section}" is not a section in the specs, so there is nothing to remove`);
  return recordProposal(checkout, proposal, [{ section, scope: found.scope, file: found.file, text: null, inSpecs: found.text }]);
}

function recordProposal(checkout: string, proposal: string, proposed: ProposedSection[]): ProposalResult[] {
  const records = readRecords(checkout);
  const judged = proposed.map((p) => ({ proposed: p, ...judgeProposal(records, proposal, p) }));
  const results = judged.map(({ proposed: p, outcome, why }) => ({ section: p.section, outcome, ...(why ? { why } : {}) }));
  if (results.some((r) => r.outcome === "refused")) return results;
  const sections = judged.flatMap(({ proposed: p, outcome }) => {
    if (outcome === "waiting") return [p];
    const record = records.find((r) => r.section === p.section);
    const isMarkedDenied = record && statusOf(currentRevision(record)) === "denied";
    return outcome === "denied" && !isMarkedDenied ? [{ ...p, repeatsDenied: true as const }] : [];
  });
  if (sections.length) appendToLedger(checkout, { did: "proposed", proposal, sections });
  return results;
}

function judgeProposal(records: SectionRecord[], proposal: string, proposed: ProposedSection): { outcome: Outcome; why?: string } {
  const record = records.find((r) => r.section === proposed.section);
  const current = record && currentRevision(record);
  const status = current && statusOf(current);
  const isOpen = status === "waiting" || status === "changes requested";
  const isOpenHere = isOpen && current!.proposal === proposal;
  const repeatsOpenText = isOpenHere && sameProposedText(current!.text, proposed.text);
  const standing = approvedStandings(records).get(proposed.section);

  if (repeatsOpenText && status === "changes requested") return { outcome: "refused", why: "changes were requested and the text is the same; revise it, or ask about the note" };
  if (repeatsOpenText) return { outcome: "already waiting" };
  if (sameProposedText(standing ? standing.text : proposed.inSpecs, proposed.text)) return { outcome: "unchanged" };
  if (isOpen && !isOpenHere) return { outcome: "refused", why: `it is ${status} in proposal ${current!.proposal}; revise it there` };
  if (isDeniedText(records, proposed)) return { outcome: "denied", why: "this exact text was denied; propose different text" };
  return { outcome: "waiting" };
}

export function submitReview(checkout: string, proposal: string, review: unknown): SectionVerdict[] {
  const verdicts = (review as { verdicts?: unknown } | null)?.verdicts;
  if (!Array.isArray(verdicts) || !verdicts.length) throw new Error('a review is {"verdicts": [{"section", "revision", "verdict", "note"}]} with at least one verdict');
  const records = readRecords(checkout);
  const problems = verdicts.flatMap((v: Partial<SectionVerdict> | null, i) => {
    const at = `verdict ${i + 1}${v?.section ? ` (${v.section})` : ""}`;
    const record = records.find((r) => r.section === v?.section);
    const current = record && currentRevision(record);
    if (!v || current?.proposal !== proposal) return [`${at}: no such section in proposal ${proposal}`];
    if (verdicts.findIndex((other) => other?.section === v.section) !== i) return [`${at}: the section is judged twice`];
    if (!VERDICTS.includes(v.verdict as Verdict)) return [`${at}: verdict must be ${VERDICTS.join(", ")}; leave a section out to keep it waiting`];
    if (v.revision !== current.revision) return [`${at}: judged revision ${v.revision}, but its text is now revision ${current.revision}; read it again`];
    if (v.note !== undefined && typeof v.note !== "string") return [`${at}: note must be text`];
    if (v.verdict === "changes requested" && !v.note?.trim()) return [`${at}: requesting changes needs a note saying what to change`];
    return [];
  });
  if (problems.length) throw new Error(`nothing was recorded:\n${problems.map((p) => `  ${p}`).join("\n")}`);
  const recorded = (verdicts as SectionVerdict[]).map(({ section, revision, verdict, note }) => ({ section, revision, verdict, ...(note?.trim() ? { note: note.trim() } : {}) }));
  appendToLedger(checkout, { did: "reviewed", proposal, verdicts: recorded });
  return recorded;
}

export function askAbout(checkout: string, section: string, note: number, question: string): void {
  const record = readRecords(checkout).find((r) => r.section === section);
  if (!record) throw new Error(`no proposal holds "${section}"`);
  if (!record.notes[note - 1]) throw new Error(`"${section}" has ${record.notes.length} note(s), and no note ${note}`);
  if (!question.trim()) throw new Error("ask a question");
  appendToLedger(checkout, { did: "asked", section, note, question: question.trim() });
}

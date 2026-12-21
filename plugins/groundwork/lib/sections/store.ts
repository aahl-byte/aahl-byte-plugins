import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { storePath } from "../store.ts";
import type { Actor, ProposedSection, Review, SectionRecord, VerdictSource } from "./types.ts";

type Deed =
  | { did: "proposed"; proposal: string; sections: (ProposedSection & { repeatsDenied?: true })[] }
  | ({ did: "reviewed" } & Review)
  | { did: "asked"; section: string; note: number; question: string };
type Entry = Deed & { at: string; by: Actor };

const ledgerFile = (checkout: string): string => storePath(checkout, "sections", "ledger.jsonl");

export const projectStoreVerdicts = (checkout: string): VerdictSource => ({
  name: "the project store",
  read: async () => readRecords(checkout),
});

export function readRecords(checkout: string): SectionRecord[] {
  const file = ledgerFile(checkout);
  if (!fs.existsSync(file)) return [];
  const records = new Map<string, SectionRecord>();
  for (const line of fs.readFileSync(file, "utf8").split("\n").filter(Boolean)) replay(records, JSON.parse(line) as Entry);
  return [...records.values()];
}

export function appendToLedger(checkout: string, deed: Deed): void {
  const file = ledgerFile(checkout);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), by: whoRuns(), ...deed })}\n`);
}

function whoRuns(env: NodeJS.ProcessEnv = process.env): Actor {
  return {
    user: os.userInfo().username,
    ...(env.AGENT_TOOLS_ROLE ? { role: env.AGENT_TOOLS_ROLE } : {}),
    ...(env.CLAUDE_CODE_SESSION_ID ? { session: env.CLAUDE_CODE_SESSION_ID } : {}),
  };
}

function replay(records: Map<string, SectionRecord>, entry: Entry): void {
  const { at, by } = entry;
  if (entry.did === "proposed") {
    for (const { section, scope, file, text, inSpecs, replaces, replacedText, repeatsDenied } of entry.sections) {
      const record = records.get(section) ?? { section, scope, file, revisions: [], notes: [] };
      const judgement = repeatsDenied ? { verdict: "denied" as const, at, by, repeatsDenied } : null;
      record.revisions.push({ revision: record.revisions.length + 1, proposal: entry.proposal, text, inSpecs, ...(replaces ? { replaces, replacedText } : {}), at, by, judgement });
      records.set(section, { ...record, file });
    }
  } else if (entry.did === "reviewed") {
    for (const { section, revision, verdict, note } of entry.verdicts) {
      const { revisions, notes } = records.get(section)!;
      revisions[revision - 1].judgement = { verdict, at, by };
      if (note) notes.push({ note: notes.length + 1, revision, text: note, at, by, questions: [] });
    }
  } else {
    records.get(entry.section)!.notes[entry.note - 1].questions.push({ question: entry.question, at, by });
  }
}

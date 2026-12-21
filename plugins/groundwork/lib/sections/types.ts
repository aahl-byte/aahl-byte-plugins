export const VERDICTS = ["approved", "denied", "changes requested"] as const;
export type Verdict = (typeof VERDICTS)[number];
export type Status = Verdict | "waiting";

export interface Actor {
  user: string;
  role?: string;
  session?: string;
}

export interface ProposedSection {
  section: string;
  scope: string;
  file: string;
  text: string | null;
  inSpecs: string | null;
  replaces?: string;
  replacedText?: string;
}

export interface Proposal {
  proposal: string;
  sections: ProposedSection[];
}

export interface SectionVerdict {
  section: string;
  revision: number;
  verdict: Verdict;
  note?: string;
}

export interface Review {
  proposal: string;
  verdicts: SectionVerdict[];
}

export interface Judgement {
  verdict: Verdict;
  at: string;
  by: Actor;
  repeatsDenied?: true;
}

export interface Revision {
  revision: number;
  proposal: string;
  text: string | null;
  inSpecs: string | null;
  replaces?: string;
  replacedText?: string;
  at: string;
  by: Actor;
  judgement: Judgement | null;
}

export interface Question {
  question: string;
  at: string;
  by: Actor;
}

export interface Note {
  note: number;
  revision: number;
  text: string;
  at: string;
  by: Actor;
  questions: Question[];
}

export interface SectionRecord {
  section: string;
  scope: string;
  file: string;
  revisions: Revision[];
  notes: Note[];
}

export interface VerdictSource {
  name: string;
  read(): Promise<SectionRecord[]>;
}

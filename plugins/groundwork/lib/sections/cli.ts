import fs from "node:fs";
import { parseArgs } from "node:util";
import { checkoutRoot, git } from "../checkout.ts";
import { readConfig } from "../config.ts";
import { changeBase } from "../diff.ts";
import { baseRefOf } from "../gate/cli.ts";
import type { Config } from "../types.ts";
import { lockedSections, type Tree } from "./locked.ts";
import { readRecords } from "./store.ts";
import { askAbout, viewSections, propose, proposeRemoval, submitReview, type ProposalResult, type SectionView } from "./review.ts";

const HELP = `groundwork sections: proposed text for scenarios, INTENT.md and agent instructions, judged section by section

  groundwork sections [<proposal>] [--json]
      each proposed section: its status, its text beside the approved, last judged and current text, notes and questions
  groundwork sections propose <proposal> --file <path> [--replaces <section>] < <text>
      proposes, or returns, every section of the text on stdin that differs from what is approved or in the specs.
      Send the Feature with its Background and scenarios, or the whole markdown file, as <path> would read.
      --replaces names the section the one new section takes over from, for a rename
  groundwork sections propose <proposal> --remove <section>
  groundwork sections ask <section> --note <n> <question>
  groundwork sections review <proposal> < <review.json>
      the owner's: records a whole review at once, {"verdicts": [{"section", "revision", "verdict", "note"}]}, where
      verdict is approved, denied or changes requested; an invalid verdict records nothing. Refused in a role session

A section is "<Feature> > <Scenario>", "<Feature> (description)", or "<path> > <heading> > <subheading>". Text is the same when only spacing and
line breaks differ. Exit 0 ok, 1 refused or denied, 2 bad arguments.`;

type Values = { json?: boolean; file?: string; replaces?: string; remove?: string; note?: string; repo?: string };

export async function sectionsCommand(argv: string[]): Promise<number> {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(HELP);
    return 0;
  }
  let values: Values;
  let args: string[];
  try {
    const text = { type: "string" } as const;
    ({ values, positionals: args } = parseArgs({ args: argv, strict: true, allowPositionals: true, options: { json: { type: "boolean" }, file: text, replaces: text, remove: text, note: text, repo: text } }));
  } catch (e) {
    console.error(`groundwork sections: ${(e as Error).message}`);
    return 2;
  }
  try {
    const checkout = checkoutRoot(values.repo ?? process.cwd());
    const cfg = readConfig(checkout);
    const [verb, ...rest] = args;
    if (verb === "propose" && rest.length === 1 && !!values.file !== !!values.remove) return proposeCommand(checkout, cfg, rest[0], values);
    if (verb === "ask" && rest.length === 2 && values.note) return askCommand(checkout, rest[0], Number(values.note), rest[1]);
    if (verb === "review" && rest.length === 1) return reviewCommand(checkout, rest[0]);
    if (!["propose", "ask", "review"].includes(verb) && !rest.length) return showCommand(viewSections(readRecords(checkout), lockedSections(checkout, cfg, specsTree(checkout, cfg)), verb), values.json === true);
  } catch (e) {
    console.error(`groundwork sections: ${(e as Error).message}`);
    return 1;
  }
  console.error(HELP);
  return 2;
}

function specsTree(checkout: string, cfg: Config): Tree {
  const commit = git(checkout, ["rev-parse", "--verify", "--quiet", `${changeBase(checkout, baseRefOf(checkout, cfg))}^{commit}`]);
  return commit ? { commit } : "working tree";
}

const stdin = (): string => fs.readFileSync(0, "utf8");

function proposeCommand(checkout: string, cfg: Config, proposal: string, { file, remove, replaces }: Values): number {
  const specs = specsTree(checkout, cfg);
  const results = remove ? proposeRemoval(checkout, cfg, specs, proposal, remove) : propose(checkout, cfg, specs, { proposal, file: file!, text: stdin(), replaces });
  console.log(results.map(describeResult).join("\n"));
  const isRefused = results.some((r) => r.outcome === "refused");
  if (isRefused) console.error("groundwork sections: nothing was recorded, since a section was refused");
  return isRefused || results.some((r) => r.outcome === "denied") ? 1 : 0;
}

const describeResult = ({ section, outcome, why }: ProposalResult): string => `${outcome}: ${section}${why ? ` (${why})` : ""}`;

function askCommand(checkout: string, section: string, note: number, question: string): number {
  askAbout(checkout, section, note, question);
  console.log(`asked about note ${note} on ${section}`);
  return 0;
}

function reviewCommand(checkout: string, proposal: string): number {
  if (process.env.AGENT_TOOLS_ROLE) throw new Error("a review is the owner's; a role session may propose and ask, not judge");
  const recorded = submitReview(checkout, proposal, JSON.parse(stdin()));
  console.log(recorded.map((v) => `${v.verdict}: ${v.section}`).join("\n"));
  return 0;
}

function showCommand(sections: SectionView[], json: boolean): number {
  if (json) console.log(JSON.stringify({ sections }, null, 2));
  else console.log(sections.length ? sections.map(describeSection).join("\n\n") : "no proposed sections");
  return 0;
}

function describeSection(s: SectionView): string {
  const isBuilt = s.status === "approved" && s.text === s.inSpecs;
  const status = s.status === "approved" ? (isBuilt ? "approved, in the specs" : "approved, ready to build") : s.status;
  const block = (label: string, text: string | null) => `  ${label}:\n${(text ?? "(removed)").replace(/^/gm, "    ")}`;
  return [
    `${s.section}\n  ${status}, revision ${s.revision}, proposal ${s.proposal}, ${s.file}${s.replaces ? `, replaces ${s.replaces}` : ""}`,
    ...(s.lastJudged && s.lastJudged.revision !== s.revision ? [block(`${s.lastJudged.verdict} text (revision ${s.lastJudged.revision})`, s.lastJudged.text)] : []),
    ...(s.approved && s.approved !== s.text && s.approved !== s.lastJudged?.text ? [block("approved text", s.approved)] : []),
    ...(s.inSpecs && !s.approved && s.inSpecs !== s.text ? [block("text in the specs", s.inSpecs)] : []),
    ...(s.replacedText ? [block("replaced text", s.replacedText)] : []),
    block("proposed text", s.text),
    ...s.notes.flatMap((n) => [`  note ${n.note} on revision ${n.revision}: ${n.text}`, ...n.questions.map((q) => `    question: ${q.question}`)]),
  ].join("\n");
}

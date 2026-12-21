import { shellComments } from "./shell.ts";
import type { Span } from "./scan.ts";

const RUN = /^\s*(?:ONBUILD\s+)?RUN\s+(?:--\S+\s+)*/i;
const HEREDOC = /<<-?(["']?)([A-Za-z_]\w*)\1/g;

export function dockerfileComments(text: string): Span[] {
  const found = new Map<number, Span>();
  const add = (span: Span) => found.has(span.start) || found.set(span.start, span);
  let at = 0;
  while (at < text.length) {
    const end = endOfInstruction(text, at);
    const instruction = text.slice(at, end);
    for (const line of instruction.matchAll(/^[ \t]*(#[^\n]*)/gm)) add({ start: at + line.index + line[0].length - line[1].length, end: at + line.index + line[0].length });
    const command = RUN.exec(instruction)?.[0];
    const tags = /^\s*(?:ONBUILD\s+)?(?:RUN|COPY|ADD)\s/i.test(instruction) ? [...instruction.matchAll(HEREDOC)].map((m) => m[2]) : [];
    const bodyEnd = tags.reduce((from, tag) => endOfHeredoc(text, from, tag), end);
    if (command && instruction[command.length] !== "[") {
      const isScript = /^<<-?["']?\w+["']?\s*$/.test(instruction.slice(command.length));
      const codeStart = isScript ? end : at + command.length;
      for (const { start, end: stop } of shellComments(text.slice(codeStart, isScript ? bodyEnd : end))) add({ start: codeStart + start, end: codeStart + stop, language: "shell" });
    }
    at = bodyEnd;
  }
  return [...found.values()].sort((a, b) => a.start - b.start);
}

function endOfInstruction(text: string, from: number): number {
  let at = from;
  let continues = false;
  do {
    const lineEnd = text.indexOf("\n", at) + 1 || text.length;
    const line = text.slice(at, lineEnd);
    const isSkipped = /^\s*(?:#.*)?$/.test(line.trimEnd());
    continues = isSkipped ? continues : /\\[ \t]*\r?\n$/.test(line);
    at = lineEnd;
  } while (continues && at < text.length);
  return at;
}

function endOfHeredoc(text: string, from: number, tag: string): number {
  const terminator = new RegExp(`^\\t*${tag}[ \\t]*(?:\\n|$(?![\\s\\S]))`, "gm");
  terminator.lastIndex = from;
  return terminator.exec(text) ? terminator.lastIndex : from;
}

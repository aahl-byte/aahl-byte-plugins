import { shellComments } from "./shell.ts";
import type { Span } from "./scan.ts";

const AT_VALUE = /(?<quoted>"(?:\\[\s\S]|[^"\\])*"|'(?:''|[^'])*')|(?<block>[|>][-+\d]*[ \t]*(?=#|\n|$))|(?<open>[[{])|(?:[!&][^\s,[\]{}]*|[-?](?=\s))/y;
const TOKEN = /(?<newline>\n)|(?<comment>(?<![^\s])#[^\n]*)|[ \t]+|(?<separator>:(?=\s))|(?<comma>,)|(?<close>[\]}])|[\s\S]/y;

export function yamlComments(text: string): Span[] {
  const found: Span[] = [];
  let atValue = true;
  let flowDepth = 0;
  let blockBody: ((lineEnd: number) => number) | null = null;
  let at = 0;
  while (at < text.length) {
    const value: RegExpExecArray | null = atValue ? matchAt(text, at, AT_VALUE) : null;
    if (value) {
      const { quoted, block, open }: Record<string, string | undefined> = value.groups!;
      if (open) flowDepth++;
      if (block) blockBody = blockScalarAt(text, at, found);
      atValue = !quoted && !block;
      at += value[0].length;
      continue;
    }
    const token = matchAt(text, at, TOKEN)!;
    const { newline, comment, separator, comma, close } = token.groups!;
    const end = at + token[0].length;
    if (comment) found.push({ start: at, end });
    if (close && flowDepth) flowDepth--;
    if (newline || separator || (comma && flowDepth)) atValue = true;
    else if (token[0].trim() && !comment) atValue = false;
    at = newline && blockBody ? blockBody(end) : end;
    if (newline) blockBody = null;
  }
  return found;
}

function matchAt(text: string, at: number, token: RegExp): RegExpExecArray | null {
  token.lastIndex = at;
  return token.exec(text);
}

function blockScalarAt(text: string, header: number, found: Span[]): (bodyStart: number) => number {
  const beforeHeader = text.slice(text.lastIndexOf("\n", header - 1) + 1, header);
  const key = /([\w.-]+)["']?:\s*(?:[!&]\S+\s+)*$/.exec(beforeHeader)?.[1];
  const parentIndent = key ? /^(?:\s*-\s+)*\s*/.exec(beforeHeader)![0].length : beforeHeader.lastIndexOf("-");
  return (bodyStart) => {
    const bodyEnd = endOfIndentedLines(text, bodyStart, parentIndent);
    if (key === "run") found.push(...shellComments(text.slice(bodyStart, bodyEnd)).map(({ start, end }): Span => ({ start: bodyStart + start, end: bodyStart + end, language: "shell" })));
    return bodyEnd;
  };
}

function endOfIndentedLines(text: string, from: number, parentIndent: number): number {
  let at = from;
  while (at < text.length) {
    const lineEnd = text.indexOf("\n", at) + 1 || text.length;
    const line = text.slice(at, lineEnd);
    const indent = line.length - line.trimStart().length;
    if (line.trim() && indent <= parentIndent) return at;
    at = lineEnd;
  }
  return at;
}

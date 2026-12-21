import path from "node:path";
import ts from "typescript";
import type { Span } from "./scan.ts";

export function scriptComments(text: string, file: string): Span[] {
  const literals = literalSpans(ts.createSourceFile(scriptName(file), text, ts.ScriptTarget.Latest));
  const comment = /\/\/[^\r\n\u2028\u2029]*|\/\*[\s\S]*?(?:\*\/|$)/g;
  comment.lastIndex = ts.getShebang(text)?.length ?? 0;
  const found: Span[] = [];
  let next = 0;
  for (let m = comment.exec(text); m; m = comment.exec(text)) {
    while (next < literals.length && literals[next].end <= m.index) next++;
    const literal = literals[next];
    if (literal && literal.start <= m.index) comment.lastIndex = literal.end;
    else found.push({ start: m.index, end: comment.lastIndex });
  }
  return found;
}

const scriptName = (file: string): string => (path.extname(file) ? file : `${file}.js`);

function literalSpans(source: ts.SourceFile): Span[] {
  const spans: Span[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isJsxText(node)) spans.push({ start: node.pos, end: node.end });
    else if (ts.isLiteralExpression(node) || ts.isTemplateMiddleOrTemplateTail(node) || ts.isTemplateHead(node)) spans.push({ start: node.getStart(source), end: node.end });
    else ts.forEachChild(node, visit);
  };
  visit(source);
  return spans.sort((a, b) => a.start - b.start);
}

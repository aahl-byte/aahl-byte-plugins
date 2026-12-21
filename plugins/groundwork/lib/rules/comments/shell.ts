import type { Span } from "./scan.ts";

type Context = "code" | "parens" | "backticks" | "quotes" | "braces";

const CODE = /(?<comment>(?<![^\s;&|()`])#[^\n]*)|<<<|<<-?[ \t]*["'\\]?(?<heredoc>[A-Za-z_][\w.-]*)["']?|(?<newline>\n)|\\[\s\S]|\$?'(?:(?<=\$')(?:\\[\s\S]|[^'\\])*|[^']*)'|(?<open>\$\{|\$?\(|["`])|(?<close>\))|[\s\S]/y;
const QUOTES = /\\[\s\S]|(?<close>")|(?<open>\$\{|\$\(|`)|[\s\S]/y;
const BRACES = /\\[\s\S]|(?<close>\})|(?<open>\$\{|\$\(|["`])|[\s\S]/y;

const TOKENS: Record<Context, RegExp> = { code: CODE, parens: CODE, backticks: CODE, quotes: QUOTES, braces: BRACES };
const OPENED: Record<string, Context> = { "${": "braces", "$(": "parens", "(": "parens", '"': "quotes", "`": "backticks" };

export function shellComments(text: string): Span[] {
  const found: Span[] = [];
  const contexts: Context[] = ["code"];
  let heredocs: string[] = [];
  let at = 0;
  while (at < text.length) {
    const context = contexts.at(-1)!;
    const token = TOKENS[context];
    token.lastIndex = at;
    const m = token.exec(text)!;
    const { comment, heredoc, newline, open, close } = m.groups!;
    const end = at + m[0].length;
    if (comment) found.push({ start: at, end });
    if (heredoc) heredocs.push(heredoc);
    const endsBackticks = open === "`" && context === "backticks";
    const endsContext = endsBackticks || (close && context !== "code" && context !== "backticks");
    if (endsContext) contexts.pop();
    else if (open) contexts.push(OPENED[open]);
    at = end;
    if (newline && heredocs.length) {
      for (const tag of heredocs) at = afterHeredoc(text, at, tag);
      heredocs = [];
    }
  }
  return found;
}

function afterHeredoc(text: string, from: number, tag: string): number {
  const terminator = new RegExp(`^\\t*${tag.replaceAll(".", "\\.")}[ \\t]*$`, "gm");
  terminator.lastIndex = from;
  return terminator.exec(text) ? terminator.lastIndex : from;
}

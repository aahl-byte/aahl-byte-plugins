import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { shellComments } from "./shell.ts";

export type Language = "typescript" | "javascript" | "css" | "scss" | "python" | "sql" | "shell";

export interface Comment {
  line: number;
  raw: string;
}

export interface CommentedFile {
  file: string;
  language: Language;
  text: string;
  comments: Comment[];
  unreadable?: string;
}

const LANGUAGE_BY_EXTENSION: Record<string, Language> = {
  ".ts": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".tsx": "typescript",
  ".js": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".jsx": "javascript",
  ".css": "css",
  ".scss": "scss",
  ".less": "scss",
  ".py": "python",
  ".pyi": "python",
  ".sql": "sql",
  ".sh": "shell",
  ".bash": "shell",
  ".zsh": "shell",
  ".ksh": "shell",
};

const LANGUAGE_BY_SHEBANG: [RegExp, Language][] = [
  [/^#!.*\b(?:ba|z|k|da)?sh\b/, "shell"],
  [/^#!.*\bpython[\d.]*\b/, "python"],
  [/^#!.*\b(?:node|bun|deno)\b/, "javascript"],
];

export async function readComments(files: string[]): Promise<CommentedFile[]> {
  const sources = files.filter(isRegularFile).flatMap((file) => {
    const language = languageOf(file);
    return language ? [{ file, language, text: fs.readFileSync(file, "utf8") }] : [];
  });
  const python = pythonComments(sources.filter((s) => s.language === "python").map((s) => s.file));
  return Promise.all(sources.map(async (s) => ({ ...s, ...(s.language === "python" ? python.get(s.file)! : { comments: await commentsIn(s.language, s.text, s.file) }) })));
}

const isRegularFile = (file: string): boolean => fs.statSync(file, { throwIfNoEntry: false })?.isFile() ?? false;

function languageOf(file: string): Language | null {
  const extension = path.extname(file).toLowerCase();
  if (extension) return LANGUAGE_BY_EXTENSION[extension] ?? null;
  const firstLine = readStart(file, 200).split("\n")[0];
  return LANGUAGE_BY_SHEBANG.find(([shebang]) => shebang.test(firstLine))?.[1] ?? null;
}

function readStart(file: string, bytes: number): string {
  const fd = fs.openSync(file, "r");
  try {
    const start = Buffer.alloc(bytes);
    return start.toString("utf8", 0, fs.readSync(fd, start, 0, bytes, 0));
  } finally {
    fs.closeSync(fd);
  }
}

async function commentsIn(language: Exclude<Language, "python">, text: string, file: string): Promise<Comment[]> {
  switch (language) {
    case "typescript":
    case "javascript":
      return atLines(text, (await import("./script.ts")).scriptComments(text, file));
    case "shell":
      return atLines(text, shellComments(text));
    case "css":
      return atLines(text, matchedComments(text, CSS));
    case "scss":
      return atLines(text, matchedComments(text, SCSS));
    case "sql":
      return atLines(text, matchedComments(text, SQL));
  }
}

export interface Span {
  start: number;
  end: number;
}

function atLines(text: string, spans: Span[]): Comment[] {
  let line = 1;
  let at = 0;
  return spans.map(({ start, end }) => {
    line += text.slice(at, start).split("\n").length - 1;
    at = start;
    return { line, raw: text.slice(start, end) };
  });
}

const CSS_BLOCK = String.raw`\/\*[\s\S]*?(?:\*\/|$)`;
const CSS_LITERAL = String.raw`"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'|\burl\(\s*[^"'\s)][^)]*\)`;
const CSS = new RegExp(`(?<comment>${CSS_BLOCK})|${CSS_LITERAL}`, "gi");
const SCSS = new RegExp(String.raw`(?<comment>\/\/[^\n]*|${CSS_BLOCK})|${CSS_LITERAL}`, "gi");
const SQL =
  /(?<comment>--[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|\be'(?:\\[\s\S]|''|[^'\\])*'|'(?:''|[^'])*'|"(?:""|[^"])*"|`[^`]*`|(?<quote>\$(?:[a-z_]\w*)?\$)(?<quoted>[\s\S]*?)\k<quote>/gi;
const SQL_STATEMENT = /^\s*(?:select|with|insert|update|delete|create|alter|drop|declare|begin|perform)\b/im;

function matchedComments(text: string, language: RegExp): Span[] {
  return [...text.matchAll(language)].flatMap((m) => {
    const { comment, quote, quoted } = m.groups!;
    const end = m.index + m[0].length;
    if (comment !== undefined) return [{ start: m.index, end }];
    if (quoted === undefined || !SQL_STATEMENT.test(quoted)) return [];
    const codeStart = end - quote.length - quoted.length;
    return matchedComments(quoted, language).map((inner) => ({ start: codeStart + inner.start, end: codeStart + inner.end }));
  });
}

type PythonFile = Pick<CommentedFile, "file" | "comments" | "unreadable">;

function pythonComments(files: string[]): Map<string, PythonFile> {
  if (!files.length) return new Map();
  const script = path.join(import.meta.dirname, "python-comments.py");
  const run = spawnSync("python3", ["-I", script, ...files], { encoding: "utf8", maxBuffer: 1024 * 1024 * 1024 });
  if (run.status === 0) return new Map((JSON.parse(run.stdout) as PythonFile[]).map((f) => [f.file, f]));
  const unreadable = `python3 could not tokenize it: ${run.error?.message ?? run.stderr.trim()}`;
  return new Map(files.map((file) => [file, { file, comments: [], unreadable }]));
}

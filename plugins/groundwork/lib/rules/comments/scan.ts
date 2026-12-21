import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { dockerfileComments } from "./dockerfile.ts";
import { shellComments } from "./shell.ts";
import { yamlComments } from "./yaml.ts";

export type Language = "typescript" | "javascript" | "css" | "scss" | "python" | "docstring" | "sql" | "shell" | "yaml" | "html" | "dockerfile";
type FileLanguage = Exclude<Language, "docstring">;

export interface Comment {
  line: number;
  raw: string;
  language: Language;
}

export interface CommentedFile {
  file: string;
  text: string;
  comments: Comment[];
  unreadable?: string;
}

const LANGUAGE_BY_EXTENSION: Record<string, FileLanguage> = {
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
  ".yml": "yaml",
  ".yaml": "yaml",
  ".html": "html",
  ".htm": "html",
  ".dockerfile": "dockerfile",
};

const DOCKERFILE_NAME = /^(?:Docker|Container)file(?:\..+)?$/;

const LANGUAGE_BY_SHEBANG: [RegExp, FileLanguage][] = [
  [/^#!.*\b(?:ba|z|k|da)?sh\b/, "shell"],
  [/^#!.*\bpython[\d.]*\b/, "python"],
  [/^#!.*\b(?:node|bun|deno)\b/, "javascript"],
];

export async function readComments(files: string[], docstringDecorators: string[] = []): Promise<CommentedFile[]> {
  const sources = files.filter(isRegularFile).flatMap((file) => {
    const language = languageOf(file);
    return language ? [{ file, language, text: fs.readFileSync(file, "utf8") }] : [];
  });
  const python = pythonComments(sources.filter((s) => s.language === "python").map((s) => s.file), docstringDecorators);
  return Promise.all(
    sources.map(async ({ file, language, text }) => (language === "python" ? { text, ...python.get(file)! } : { file, text, comments: atLines(text, await commentSpans(language, text, file), language) })),
  );
}

const isRegularFile = (file: string): boolean => fs.statSync(file, { throwIfNoEntry: false })?.isFile() ?? false;

function languageOf(file: string): FileLanguage | null {
  if (DOCKERFILE_NAME.test(path.basename(file))) return "dockerfile";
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

async function commentSpans(language: Exclude<FileLanguage, "python">, text: string, file: string): Promise<Span[]> {
  switch (language) {
    case "typescript":
    case "javascript":
      return (await import("./script.ts")).scriptComments(text, file);
    case "shell":
      return shellComments(text);
    case "css":
      return matchedComments(text, CSS);
    case "scss":
      return matchedComments(text, SCSS);
    case "sql":
      return sqlComments(text);
    case "yaml":
      return yamlComments(text);
    case "dockerfile":
      return dockerfileComments(text);
    case "html":
      return htmlComments(text);
  }
}

export interface Span {
  start: number;
  end: number;
  language?: Language;
}

const shifted = (spans: Span[], by: number): Span[] => spans.map((span) => ({ ...span, start: by + span.start, end: by + span.end }));

function atLines(text: string, spans: Span[], fileLanguage: FileLanguage): Comment[] {
  let line = 1;
  let at = 0;
  return spans.map(({ start, end, language = fileLanguage }) => {
    line += text.slice(at, start).split("\n").length - 1;
    at = start;
    return { line, raw: text.slice(start, end), language };
  });
}

const CSS_BLOCK = String.raw`\/\*[\s\S]*?(?:\*\/|$)`;
const CSS_LITERAL = String.raw`"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'|\burl\(\s*[^"'\s)][^)]*\)`;
const CSS = new RegExp(`(?<comment>${CSS_BLOCK})|${CSS_LITERAL}`, "gi");
const SCSS = new RegExp(String.raw`(?<comment>\/\/[^\n]*|${CSS_BLOCK})|${CSS_LITERAL}`, "gi");
const matchedComments = (text: string, language: RegExp): Span[] =>
  [...text.matchAll(language)].filter((m) => m.groups!.comment !== undefined).map((m) => ({ start: m.index, end: m.index + m[0].length }));

const SQL =
  /(?<comment>--[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|\be'(?:\\[\s\S]|''|[^'\\])*'|'(?<literal>(?:''|[^'])*)'|"(?:""|[^"])*"|`[^`]*`|(?<quote>\$(?:[a-z_]\w*)?\$)(?<quoted>[\s\S]*?)\k<quote>/gi;
const SQL_STATEMENT =
  /^\s*(?:select\b|with\s+(?:recursive\s+)?\w+\s+as\b|insert\s+into\b|update\s+[\w."]+\s+set\b|delete\s+from\b|(?:create|alter|drop)\s+(?:or\s+replace\s+)?(?:table|view|function|procedure|index|unique|temp|type|schema|trigger|materialized)\b|declare\b|begin\b|perform\b|(?:left|right|inner|full|cross)\s+(?:outer\s+)?join\b)/im;
const DESCRIBES_AN_OBJECT = /\bcomment\s+on\s[^;']*\sis\s*$/i;

function sqlComments(text: string): Span[] {
  return [...text.matchAll(SQL)].flatMap((m) => {
    const { comment, literal, quote, quoted } = m.groups!;
    const end = m.index + m[0].length;
    if (comment !== undefined) return [{ start: m.index, end }];
    const dynamic = literal?.replaceAll("''", "' ") ?? quoted;
    if (dynamic === undefined || !SQL_STATEMENT.test(dynamic) || DESCRIBES_AN_OBJECT.test(text.slice(0, m.index))) return [];
    return shifted(sqlComments(dynamic), m.index + (quote?.length ?? 1));
  });
}

const HTML =
  /(?<comment><!--[\s\S]*?(?:-->|$))|<(?<tag>script|style|textarea|title)\b(?<attributes>(?:"[^"]*"|'[^']*'|[^'">])*)>(?<code>[\s\S]*?)<\/\k<tag>\s*>|<\/?[a-z](?:"[^"]*"|'[^']*'|[^'">])*>/gi;
const RUNS_AS_SCRIPT = /^(?:(?!\btype\s*=)[\s\S])*$|\btype\s*=\s*["']?(?:module|text\/javascript|application\/javascript|text\/babel)\b/i;

async function htmlComments(text: string): Promise<Span[]> {
  const spans = [...text.matchAll(HTML)].map(async (m): Promise<Span[]> => {
    const { comment, tag, attributes, code } = m.groups!;
    if (comment !== undefined) return [{ start: m.index, end: m.index + m[0].length }];
    const language = tag?.toLowerCase() === "style" ? "css" : tag?.toLowerCase() === "script" && RUNS_AS_SCRIPT.test(attributes) ? "javascript" : null;
    if (!language) return [];
    const codeStart = m.index + m[0].indexOf(">", 1 + tag.length + attributes.length) + 1;
    return shifted(await commentSpans(language, code, "inline.js"), codeStart).map((span) => ({ ...span, language }));
  });
  return (await Promise.all(spans)).flat();
}

type PythonFile = Pick<CommentedFile, "file" | "comments" | "unreadable">;

function pythonComments(files: string[], decorators: string[]): Map<string, PythonFile> {
  if (!files.length) return new Map();
  const script = path.join(import.meta.dirname, "python-comments.py");
  const run = spawnSync("python3", ["-I", script], { input: JSON.stringify({ files, decorators }), encoding: "utf8", maxBuffer: 1024 * 1024 * 1024 });
  if (run.status === 0) return new Map((JSON.parse(run.stdout) as PythonFile[]).map((f) => [f.file, { ...f, comments: f.comments.map((c) => ({ ...c, language: c.language ?? "python" })) }]));
  const unreadable = `python3 could not parse it: ${run.error?.message ?? run.stderr.trim()}`;
  return new Map(files.map((file) => [file, { file, comments: [], unreadable }]));
}

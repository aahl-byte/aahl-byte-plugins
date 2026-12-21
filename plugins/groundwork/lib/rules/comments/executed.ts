import { GUARDS, extendedTestCall } from "../../tests/guards.ts";
import type { Comment, CommentedFile, Language } from "./scan.ts";

export interface CommentLine {
  line: number;
  text: string;
}

const list = (item: string): string => String.raw`${item}(?:\s*,\s*${item})*`;

const LINT_RULES = list(String.raw`[@\w./-]+`);
const LINT_SEVERITIES = list(String.raw`[@\w./-]+\s*:\s*(?:["']?(?:off|warn|error)["']?|[012])`);
const GLOBALS = list(String.raw`[\w$]+(?:\s*:\s*\w+)?`);
const BUNDLER_VALUE = String.raw`(?:true|false|\d+|"[^"\s]*"|'[^'\s]*'|\/\S+\/\w*)`;
const BUNDLER_OPTIONS = list(String.raw`(?:webpack|turbopack)[A-Z]\w*:\s*(?:${BUNDLER_VALUE}|\[${list(BUNDLER_VALUE)}\])`);
const RENOVATE = /^renovate:(?:\s+\w+=\S+)+$/;
const PYTHON_CODES = String.raw`[A-Z]+\d+(?:[\s,]+[A-Z]+\d+)*`;

const FORMATTER = [/^prettier-ignore(?:-start|-end)?$/];
const SOURCE_MAP = [/^[#@]\s*source(?:Mapping)?URL=\S+$/];

const TYPESCRIPT = [
  ...FORMATTER,
  ...SOURCE_MAP,
  /^@ts-(?:expect-error|ignore|nocheck|check)(?::?\s+TS\d+)?$/,
  /^<(?:reference|amd-module|amd-dependency)\s[^<>]*\/>$/,
  new RegExp(String.raw`^eslint-disable-(?:next-)?line(?:\s+${LINT_RULES})?$`),
  new RegExp(`^${BUNDLER_OPTIONS}$`),
  /^@vite-ignore$/,
  /^@refresh\s+reset$/,
  /^[#@]__(?:PURE|NO_SIDE_EFFECTS|INLINE|NOINLINE|KEY)__$/,
  /^(?:istanbul|c8|v8)\s+ignore\s+(?:next|if|else|file|start|stop)(?:\s+\d+)?$/,
  /^node:coverage\s+(?:disable|enable|ignore\s+next(?:\s+\d+)?)$/,
  /^@(?:jest-environment|vitest-environment|jsx|jsxFrag|jsxRuntime|jsxImportSource)\s+\S+$/,
  /^@(?:jest|vitest)-environment-options\s+\{.*\}$/,
];

const ESLINT_BLOCKS = [
  new RegExp(String.raw`^eslint-(?:disable|enable)(?:\s+${LINT_RULES})?$`),
  new RegExp(String.raw`^eslint\s+${LINT_SEVERITIES}$`),
  new RegExp(String.raw`^(?:globals?|exported)\s+${GLOBALS}$`),
];

const JAVASCRIPT = [
  ...TYPESCRIPT,
  /^@(?:type|satisfies|returns?)\s+\{.+\}$/,
  /^@(?:param|property|prop|typedef)\s+\{.+\}\s+[\w.$[\]=]+$/,
];

const CSS = [...FORMATTER, ...SOURCE_MAP, new RegExp(String.raw`^stylelint-(?:disable|enable)(?:-next-line|-line)?(?:\s+${LINT_RULES})?$`)];

const PYTHON = [
  /^type:\s*ignore(?:\[[\w,\s-]+\])?$/,
  new RegExp(String.raw`^(?:(?:ruff|flake8):\s*)?noqa(?::\s*${PYTHON_CODES})?$`, "i"),
  new RegExp(String.raw`^nosec(?::?\s+${PYTHON_CODES})?$`),
  /^pyright:\s*(?:ignore(?:\[[\w,\s-]+\])?|basic|standard|strict)$/,
  new RegExp(String.raw`^(?:mypy|pyright):\s*${list(String.raw`[\w-]+\s*=\s*[\w-]+`)}$`),
  /^mypy:\s*[\w-]+$/,
  new RegExp(String.raw`^pylint:\s*(?:skip-file|(?:disable|disable-next|enable)\s*=\s*${list(String.raw`[\w-]+`)})$`),
  /^pragma:\s*no\s+(?:cover|branch)$/,
  /^(?:fmt|yapf):\s*(?:off|on|skip|disable|enable)$/,
  /^isort:\s*(?:skip|skip_file|off|on|split)$/,
  /^-\*-\s*coding[:=]\s*[\w.-]+\s*-\*-$/,
  /^coding[:=]\s*[\w.-]+$/,
];

const SQL = [
  ...FORMATTER,
  /^\+\s*(?:\w+\([^()]*\)\s*)+$/,
  /^!\d{5,6}\s.+$/,
  /^sqlfluff:[\w:.,-]+$/,
  new RegExp(String.raw`^noqa(?::\s*(?:(?:disable|enable)=)?${list(String.raw`[\w.]+`)})?$`),
  /^>\s*statement-breakpoint$/,
  /^\+goose\s+(?:Up|Down|StatementBegin|StatementEnd|NO TRANSACTION)$/,
  /^migrate:(?:up|down)(?:\s+transaction:false)?$/,
  /^name:\s*\w+\s+:\w+$/,
];

const SHELL = [RENOVATE, /^shellcheck\s+(?:(?:disable|enable|source|source-path|shell|external-sources)=\S+\s*)+$/];

const YAML = [
  ...FORMATTER,
  RENOVATE,
  /^yaml-language-server:\s*\$schema=\S+$/,
  new RegExp(String.raw`^yamllint\s+(?:disable|enable|disable-line|disable-file)(?:\s+rule:[\w-]+)*$`),
  new RegExp(String.raw`^(?:noqa(?::\s*${list(String.raw`[\w[\]-]+`)})?|zizmor:\s*ignore\[${list(String.raw`[\w-]+`)}\])$`),
  /^checkov:skip=\w+$/,
  /^cloud-config$/,
];

const DOCKERFILE = [
  RENOVATE,
  /^(?:syntax|escape|check)\s*=\s*\S+$/,
  new RegExp(String.raw`^hadolint\s+(?:global\s+)?ignore=${list(String.raw`\w+`)}$`),
  /^checkov:skip=\w+$/,
];

const HTML = [...FORMATTER, /^\[if\s[^\]]+\]>?[\s\S]*$/, /^<!\[endif\]$/, /^#(?:include|echo|if|elif|else|endif|set)\b(?:\s+\w+="[^"\s]*")*$/, /^(?:ssr-outlet|app-html|app-head|preload-links)$/];

const DIRECTIVES: Record<Language, RegExp[]> = {
  typescript: TYPESCRIPT,
  javascript: JAVASCRIPT,
  css: CSS,
  scss: CSS,
  python: PYTHON,
  docstring: [],
  sql: SQL,
  yaml: YAML,
  dockerfile: DOCKERFILE,
  html: HTML,
  shell: SHELL,
};

const BLOCK_DIRECTIVES: Partial<Record<Language, RegExp[]>> = { typescript: ESLINT_BLOCKS, javascript: ESLINT_BLOCKS };

const LICENSE_STATEMENTS = [
  /!?\s*@(?:license|preserve)(?:[ \t]+[\w.+-]+)?\s*/y,
  /!?\s*SPDX-License-Identifier:[ \t]*[\w.+() -]+\s*/y,
  /!?\s*(?:SPDX-FileCopyrightText:|(?:copyright\b|\(c\)|©)[ \t]*(?:\(c\)|©)?)[ \t]*\d{4}[^\n]{0,60}\s*/iy,
  /All rights reserved\.?\s*/iy,
  /Permission is hereby granted, free of charge[\s\S]*?DEALINGS IN THE\s+SOFTWARE\.?\s*/y,
  /Licensed under the Apache License[\s\S]*?limitations under the\s+License\.?\s*/y,
  /Redistribution and use in source and binary forms[\s\S]*?POSSIBILITY OF\s+SUCH DAMAGE\.?\s*/y,
  /Licensed under the [\w. -]{1,40} licen[sc]e(?:[.,]? See (?:the )?LICENSE[\w. ]{0,60})?\.?\s*/iy,
];

type Executes = (line: string, comment: Comment) => boolean;

export function proseLines({ text, comments }: CommentedFile, allow: RegExp[]): CommentLine[] {
  const executes: Executes = (line, { raw, language }) => {
    const directives = language === "python" ? line.split(/\s+#\s*/) : [line];
    const executed = [...DIRECTIVES[language], ...(raw.startsWith("/*") ? (BLOCK_DIRECTIVES[language] ?? []) : [])];
    return directives.every((d) => executed.some((pattern) => pattern.test(d))) || allow.some((pattern) => pattern.test(line));
  };
  const explainsGuardedTest = guardReasonIn(text);
  const afterShebang = comments.filter((comment) => !isShebang(comment));
  return adjacentComments(withoutInlineScriptMetadata(afterShebang))
    .filter((run) => !isLicense(run))
    .flat()
    .filter((comment) => !isLicense([comment]) && !explainsGuardedTest(comment) && !isPinnedVersion(comment, text))
    .filter((comment) => !executes(bodyOf([comment]).replace(/\s+/g, " "), comment))
    .flatMap((comment) => linesOfProse(comment, executes));
}

function isPinnedVersion({ line, raw, language }: Comment, text: string): boolean {
  if (language !== "yaml") return false;
  const pinned = text.split("\n")[line - 1].replace(raw, "").trimEnd();
  return /\buses:\s*\S+@[0-9a-f]{40}$/.test(pinned) && /^v?\d+(?:\.\d+)*$/.test(withoutDelimiters(raw));
}

const isShebang = ({ line, raw }: Comment): boolean => line === 1 && raw.startsWith("#!");

function withoutInlineScriptMetadata(comments: Comment[]): Comment[] {
  const opening = comments.findIndex((comment) => comment.language === "python" && bodyOf([comment]) === "/// script");
  const closing = comments.findIndex((comment, i) => i > opening && bodyOf([comment]) === "///");
  if (opening < 0 || closing < 0) return comments;
  const metadata = comments.slice(opening, closing + 1);
  const isOneBlock = adjacentComments(metadata).length === 1;
  const holdsComment = metadata.some((comment) => bodyOf([comment]).includes("#"));
  return isOneBlock && !holdsComment ? comments.filter((comment) => !metadata.includes(comment)) : comments;
}

function linesOfProse(comment: Comment, executes: Executes): CommentLine[] {
  const lines = comment.raw.split("\n").map((raw, i) => ({ line: comment.line + i, text: raw.trim(), body: withoutDelimiters(raw) }));
  const worded = lines.filter(({ body }) => /[\p{L}\p{N}]/u.test(body));
  const prose = worded.filter(({ body }) => !executes(body, comment));
  if (worded.length && !prose.length) return [];
  const [opening] = lines;
  const openingIsReported = prose.includes(opening) || executes(opening.body, comment);
  const openingWithFirstWords = { line: opening.line, text: `${opening.text} ${worded[0]?.body ?? ""}`.trim() };
  return [...(openingIsReported ? [] : [openingWithFirstWords]), ...prose.map(({ line, text }) => ({ line, text }))];
}

function adjacentComments(comments: Comment[]): Comment[][] {
  const runs: Comment[][] = [];
  for (const comment of comments) {
    const previous = runs.at(-1)?.at(-1);
    if (previous && comment.line === lastLine(previous) + 1) runs.at(-1)!.push(comment);
    else runs.push([comment]);
  }
  return runs;
}

const lastLine = ({ line, raw }: Comment): number => line + raw.split("\n").length - 1;

const bodyOf = (run: Comment[]): string =>
  run
    .flatMap(({ raw }) => raw.split("\n").map(withoutDelimiters))
    .join("\n")
    .trim();

const withoutDelimiters = (line: string): string =>
  line
    .replace(/(?:\*\/|-->)\s*$/, "")
    .replace(/^\s*(?:<!--|\/\*+|\/{2,}|\*+|#+|-{2,})?/, "")
    .trim();

function isLicense(run: Comment[]): boolean {
  const body = bodyOf(run);
  let at = 0;
  while (at < body.length) {
    const next = LICENSE_STATEMENTS.map((statement) => {
      statement.lastIndex = at;
      return statement.test(body) ? statement.lastIndex : at;
    }).find((end) => end > at);
    if (!next) return false;
    at = next;
  }
  return body.length > 0;
}

function guardReasonIn(text: string): (comment: Comment) => boolean {
  const lines = text.split("\n");
  const extended = extendedTestCall(text);
  return ({ line, raw }) => {
    if (raw.includes("\n")) return false;
    const body = withoutDelimiters(raw);
    const guard = GUARDS.find((g) => g.marker && body.startsWith(g.marker) && body.length > g.marker.length);
    if (!guard) return false;
    const guarded = guard.id === "browser-test" && extended ? [...guard.patterns, extended] : guard.patterns;
    const readByGuard = [lines[line - 1].replace(raw, ""), lines[line] ?? ""];
    return readByGuard.some((code) => guarded.some((pattern) => pattern.test(code)));
  };
}

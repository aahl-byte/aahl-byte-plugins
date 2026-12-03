// The repo's import graph: which code file imports which, read from each file's specifiers and resolved as
// TypeScript resolves them, so the gate can ask who imports a file and what a file imports. Beside the imports it
// holds links a runner never follows: code naming a linked file such as a .sql by its path, and code calling an API
// route's URL.
import fs from "node:fs";
import path from "node:path";
import { parseJsonc } from "../config.ts";
import { repoFiles, type Change } from "../diff.ts";

export const CODE_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"];

/** An import as written: its specifier, the names it takes ("*" for every name), and whether it carries only types. */
export interface ImportSpec {
  specifier: string;
  names: string[] | "*";
  typeOnly: boolean;
  /** an `export ... from`, which passes names on without using them */
  reexport: boolean;
  /** for a re-export, the name each of `names` leaves under; `export * as ns` leaves under ["ns"] */
  exportedAs?: string[];
  /** a template specifier, each substitution written `${}`, which may name any file its static text fits */
  template?: boolean;
}

/** An import between two of the repo's files, or a link: `file` when `from` names `to` by its path, `route` when `from` calls the URL route handler `to` serves. */
export interface ImportEdge extends Omit<ImportSpec, "specifier"> {
  from: string;
  to: string;
  link?: "file" | "route";
}

/** The files code names by path that the graph links to, unless gate.relatedTest.linked says otherwise. */
export const DEFAULT_LINKED = ["**/*.sql"];

export interface ImportGraph {
  files: Set<string>;
  imports: Map<string, ImportEdge[]>;
  importers: Map<string, ImportEdge[]>;
  edges: number;
}

export const isCode = (file: string) => CODE_EXTENSIONS.includes(path.extname(file)) && !/\.d\.[cm]?ts$/.test(file);

/** The repo's code files, tracked or untracked-but-not-ignored, declaration files left out. */
export function codeFiles(root: string): string[] {
  return repoFiles(root).filter(isCode);
}

/**
 * Reads and resolves every import in the repo's code files; a specifier that resolves outside them, such as a package,
 * is dropped. Each string a code file holds that names one of the `linked` files, or the URL of one of its route
 * handlers, becomes a link to it.
 */
export function buildImportGraph(root: string, linked: string[] = DEFAULT_LINKED): ImportGraph {
  const all = repoFiles(root);
  const files = all.filter(isCode);
  const linkedFiles = all.filter((f) => !isCode(f) && linked.some((g) => path.matchesGlob(f, g)));
  const graph: ImportGraph = { files: new Set([...files, ...linkedFiles]), imports: new Map(), importers: new Map(), edges: 0 };
  const resolve = resolverFor(root, new Set(files));
  const named = fileNamer(linkedFiles);
  const handlers = routeHandlers(files);
  const add = (edge: ImportEdge) => {
    const into = graph.importers.get(edge.to) ?? [];
    into.push(edge);
    graph.importers.set(edge.to, into);
  };
  for (const from of files) {
    const text = fs.readFileSync(path.join(root, from), "utf8");
    const out: ImportEdge[] = [];
    for (const { specifier, template, ...spec } of scanImports(text)) {
      const targets = template ? resolve.template(from, specifier) : [resolve(from, specifier)];
      for (const to of targets) {
        if (!to || to === from) continue;
        const edge = { from, to, ...spec };
        out.push(edge);
        add(edge);
      }
    }
    graph.imports.set(from, out);
    graph.edges += out.length;
    const links = new Map<string, "file" | "route">();
    for (const literal of stringLiterals(text)) {
      for (const to of named(from, literal)) links.set(to, "file");
      for (const to of handlers(literal)) if (to !== from) links.set(to, "route");
    }
    for (const [to, link] of links) add({ from, to, names: "*", typeOnly: false, reexport: false, link });
  }
  return graph;
}

/** Every string a source holds, quoted or a template, with each template substitution read as `${}`. */
export function stringLiterals(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/(["'])((?:\\.|(?!\1)[^\\\n])*)\1|`((?:\\.|\$\{[^}]*\}|[^`\\])*)`/g)) {
    out.push(m[3] !== undefined ? m[3].replace(/\$\{[^}]*\}/g, "${}") : m[2]);
  }
  return out;
}

/** Finds the linked files a string names: by its whole path, by a tail of it, or relative to the naming file. */
function fileNamer(linkedFiles: string[]): (from: string, literal: string) => string[] {
  const byName = new Map<string, string[]>();
  for (const f of linkedFiles) byName.set(path.posix.basename(f), [...(byName.get(path.posix.basename(f)) ?? []), f]);
  return (from, literal) => {
    if (literal.includes("${}")) return [];
    const candidates = byName.get(path.posix.basename(literal)) ?? [];
    if (!candidates.length) return [];
    const bare = literal.replace(/^\.?\//, "");
    const relative = path.posix.join(path.posix.dirname(from), literal);
    return candidates.filter((f) => f === relative || f === bare || f.endsWith(`/${bare}`));
  };
}

const ROUTE_HANDLER = /^(?:src\/)?(?:app\/(?:(.*)\/)?route|pages\/(api(?:\/.*)?))\.[cm]?[jt]sx?$/;

/** Whether a file is a Next.js route handler, which serves a URL and renders no screen. */
export const isRouteHandler = (file: string): boolean => handlerSegments(file) !== null;

/** The URL a route handler file serves, by Next.js's rules, as its path segments; null for any other file. */
function handlerSegments(file: string): string[] | null {
  const m = ROUTE_HANDLER.exec(file);
  if (!m) return null;
  const segments = (m[1] ?? m[2] ?? "").split("/").filter((s) => s && !/^\(.*\)$/.test(s) && !s.startsWith("@"));
  if (m[2] && segments[segments.length - 1] === "index") segments.pop();
  return segments.some((s) => s.startsWith("_")) ? null : segments;
}

/**
 * Finds the route handler a string calls: a path starting with `/`, its query and hash left off, whose segments fit a
 * handler's, a template substitution fitting only a dynamic segment. The handler with the most literal segments wins,
 * as Next.js routes it.
 */
function routeHandlers(files: string[]): (literal: string) => string[] {
  const handlers = files.flatMap((file) => {
    const segments = handlerSegments(file);
    return segments ? [{ file, segments }] : [];
  });
  return (literal) => {
    if (!handlers.length || !/^(?:\$\{\})?\/[^\s]*$/.test(literal)) return [];
    const wanted = literal.replace(/^\$\{\}/, "").split(/[?#]/)[0].split("/").filter(Boolean);
    let best = -1;
    let found: string[] = [];
    for (const h of handlers) {
      const score = fitScore(wanted, h.segments);
      if (score === null || score < best) continue;
      if (score > best) found = [];
      best = score;
      found.push(h.file);
    }
    return found;
  };
}

/** How many literal segments a called path shares with a handler's when it fits, or null when it does not. */
function fitScore(wanted: string[], segments: string[]): number | null {
  let score = 0;
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    if (/^\[\[?\.\.\./.test(s)) return wanted.length >= i + (s.startsWith("[[") ? 0 : 1) ? score : null;
    const w = wanted[i];
    if (w === undefined) return null;
    if (/^\[.+\]$/.test(s)) continue;
    if (w !== s) return null;
    score++;
  }
  return wanted.length === segments.length ? score : null;
}

const graphs = new WeakMap<Change, ImportGraph>();

/** The import graph of the checkout as this change leaves it, built once for every step that reads the change. */
export function changeGraph(checkout: string, change: Change, linked: string[] = DEFAULT_LINKED): ImportGraph {
  let graph = graphs.get(change);
  if (!graph) graphs.set(change, (graph = buildImportGraph(checkout, linked)));
  return graph;
}

/** What `file` imports, each resolved to a repo file. */
export function importsOf(graph: ImportGraph, file: string): ImportEdge[] {
  return graph.imports.get(file) ?? [];
}

/**
 * Every file that imports `file`, directly or through others, with the fewest imports between them (1 is direct).
 * `depth` bounds the chain; type-only imports are followed only when `types` is set, since they run nothing, and links
 * only when `links` is set, since no test runner follows them; "file" follows only links to files named by path.
 */
export function importersOf(graph: ImportGraph, file: string, { depth = Infinity, types = false, links = false }: { depth?: number; types?: boolean; links?: boolean | "file" } = {}): Map<string, number> {
  const found = new Map<string, number>();
  let frontier = [file];
  for (let d = 1; d <= depth && frontier.length; d++) {
    const next: string[] = [];
    for (const target of frontier) {
      for (const edge of graph.importers.get(target) ?? []) {
        const follows = !edge.link || links === true || links === edge.link;
        if ((edge.typeOnly && !types) || !follows || edge.from === file || found.has(edge.from)) continue;
        found.set(edge.from, d);
        next.push(edge.from);
      }
    }
    frontier = next;
  }
  return found;
}

// ---- reading specifiers ----

/** The imports a source text makes: import and export-from statements, dynamic `import()` and `require()`. */
export function scanImports(text: string): ImportSpec[] {
  const toks = tokenize(text);
  const out: ImportSpec[] = [];
  for (let i = 0; i < toks.length; i++) {
    const tok = toks[i];
    if (tok.kind !== "word" || isMemberAccess(toks, i)) continue;
    const found = tok.text === "import" ? readImport(toks, i) : tok.text === "export" ? readExportFrom(toks, i) : tok.text === "require" ? readRequire(toks, i) : null;
    if (found) out.push(found);
  }
  return out;
}

/** `a.import` or `x.require` is a property, while `...require(x)` spreads a real call. */
const isMemberAccess = (toks: Token[], i: number) => toks[i - 1]?.text === "." && toks[i - 2]?.text !== ".";

function readImport(toks: Token[], i: number): ImportSpec | null {
  const next = toks[i + 1];
  if (next?.text === "(") return callSpecifier(toks, i + 2);
  if (next?.kind === "string") return { specifier: next.text, names: [], typeOnly: false, reexport: false };
  const typeKeyword = next?.text === "type" && toks[i + 2] && toks[i + 2].text !== "from" && toks[i + 2].text !== ",";
  const clause = readClause(toks, typeKeyword ? i + 2 : i + 1);
  if (!clause) return null;
  return { specifier: clause.specifier, names: clause.names, typeOnly: typeKeyword || clause.allTypes, reexport: false };
}

function readExportFrom(toks: Token[], i: number): ImportSpec | null {
  let j = i + 1;
  const typeKeyword = toks[j]?.text === "type" && (toks[j + 1]?.text === "{" || toks[j + 1]?.text === "*");
  if (typeKeyword) j++;
  if (toks[j]?.text === "*") {
    const as = toks[j + 1]?.text === "as" ? toks[j + 2]?.text : undefined;
    if (as) j += 2;
    if (toks[j + 1]?.text !== "from" || toks[j + 2]?.kind !== "string") return null;
    return { specifier: toks[j + 2].text, names: "*", typeOnly: typeKeyword, reexport: true, ...(as ? { exportedAs: [as] } : {}) };
  }
  if (toks[j]?.text !== "{") return null;
  const clause = readClause(toks, j);
  if (!clause || clause.names === "*") return null;
  return { specifier: clause.specifier, names: clause.names, typeOnly: typeKeyword || clause.allTypes, reexport: true, exportedAs: clause.aliases };
}

function readRequire(toks: Token[], i: number): ImportSpec | null {
  if (toks[i + 1]?.text !== "(") return null;
  const spec = callSpecifier(toks, i + 2);
  return spec && (spec.template || toks[i + 3]?.text === ")") ? spec : null;
}

/** The specifier an `import(` or `require(` call opens with at `j`: a string, or a template with each substitution as `${}`. */
function callSpecifier(toks: Token[], j: number): ImportSpec | null {
  const first = toks[j];
  if (first?.kind === "string") return { specifier: first.text, names: "*", typeOnly: false, reexport: false };
  if (first?.kind !== "template") return null;
  const parts = [first];
  for (let k = j + 1; !parts[parts.length - 1].closes && k < toks.length; k++) if (toks[k].kind === "template") parts.push(toks[k]);
  if (!parts[parts.length - 1].closes) return null;
  const specifier = parts.map((p) => p.text).join("${}");
  return { specifier, names: "*", typeOnly: false, reexport: false, ...(parts.length > 1 ? { template: true } : {}) };
}

interface Clause {
  specifier: string;
  names: string[] | "*";
  aliases: string[];
  /** every named binding is marked `type` */
  allTypes: boolean;
}

/** An import clause up to its `from "x"`: a default name, `* as ns`, and `{ a, b as c, type d }`; null when malformed. */
function readClause(toks: Token[], j: number): Clause | null {
  const names: string[] = [];
  const aliases: string[] = [];
  let star = false;
  let allTypes = true;
  while (j < toks.length) {
    const tok = toks[j];
    if (tok.text === "from" && toks[j + 1]?.kind === "string") return { specifier: toks[j + 1].text, names: star ? "*" : names, aliases, allTypes: allTypes && names.length > 0 };
    if (tok.text === ",") j++;
    else if (tok.text === "*" && toks[j + 1]?.text === "as" && toks[j + 2]?.kind === "word") {
      star = true;
      allTypes = false;
      j += 3;
    } else if (tok.text === "{") {
      j++;
      while (j < toks.length && toks[j].text !== "}") {
        const inlineType = toks[j].text === "type" && ![",", "}", "as"].includes(toks[j + 1]?.text);
        if (inlineType) j++;
        const name = toks[j];
        if (name.kind !== "word" && name.kind !== "string") return null;
        const alias = toks[j + 1]?.text === "as" ? toks[j + 2]?.text : name.text;
        j += toks[j + 1]?.text === "as" ? 3 : 1;
        names.push(name.text);
        aliases.push(alias ?? name.text);
        if (!inlineType) allTypes = false;
        if (toks[j]?.text === ",") j++;
        else if (toks[j]?.text !== "}") return null;
      }
      j++;
    } else if (tok.kind === "word") {
      names.push("default");
      aliases.push(tok.text);
      allTypes = false;
      j++;
    } else return null;
  }
  return null;
}

// ---- tokens ----

interface Token {
  kind: "word" | "string" | "template" | "punct" | "other";
  text: string;
  /** for a template's text: whether it ends the template, rather than opening a `${` substitution */
  closes?: boolean;
}

/** Keywords after which a `/` starts a regular expression rather than a division. */
const BEFORE_REGEX = new Set(["return", "typeof", "case", "do", "else", "in", "of", "new", "delete", "void", "throw", "instanceof", "yield", "await"]);

/**
 * Words, strings and punctuation, with comments, template text and regular expressions passed over. A quoted string
 * ends at a line break, so a stray apostrophe in JSX text costs at most the rest of its line.
 */
export function tokenize(src: string): Token[] {
  const out: Token[] = [];
  // open braces inside each template substitution we are in, innermost last
  const substitutions: number[] = [];
  const n = src.length;
  let i = 0;
  while (i < n) {
    const c = src.charCodeAt(i);
    const ch = src[i];
    if (c === 32 || c === 10 || c === 9 || c === 13) i++;
    else if (ch === "/" && src[i + 1] === "/") i = lineEnd(src, i);
    else if (ch === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      i = end < 0 ? n : end + 2;
    } else if (ch === "'" || ch === '"') {
      const end = quotedEnd(src, i);
      out.push({ kind: "string", text: src.slice(i + 1, end - (src[end - 1] === ch ? 1 : 0)) });
      i = end;
    } else if (ch === "`") i = templateEnd(src, i + 1, substitutions, out);
    else if (ch === "}" && substitutions.length && substitutions[substitutions.length - 1] === 0) {
      substitutions.pop();
      i = templateEnd(src, i + 1, substitutions, out);
    } else if (ch === "/" && regexMayStart(out[out.length - 1])) {
      i = regexEnd(src, i);
      out.push({ kind: "other", text: "/" });
    } else if (isIdentStart(c)) {
      let j = i + 1;
      while (j < n && isIdentPart(src.charCodeAt(j))) j++;
      out.push({ kind: "word", text: src.slice(i, j) });
      i = j;
    } else if (c >= 48 && c <= 57) {
      let j = i + 1;
      while (j < n && (isIdentPart(src.charCodeAt(j)) || src[j] === ".")) j++;
      out.push({ kind: "other", text: src.slice(i, j) });
      i = j;
    } else {
      if (substitutions.length && ch === "{") substitutions[substitutions.length - 1]++;
      if (substitutions.length && ch === "}") substitutions[substitutions.length - 1]--;
      out.push({ kind: "punct", text: ch });
      i++;
    }
  }
  return out;
}

const isIdentStart = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36 || c > 127;
const isIdentPart = (c: number) => isIdentStart(c) || (c >= 48 && c <= 57);

function lineEnd(src: string, i: number): number {
  const end = src.indexOf("\n", i);
  return end < 0 ? src.length : end;
}

/** Past the closing quote, or at the line break or end that cuts the string short. */
function quotedEnd(src: string, i: number): number {
  const quote = src[i];
  let j = i + 1;
  while (j < src.length) {
    const ch = src[j];
    if (ch === "\\") j += 2;
    else if (ch === quote) return j + 1;
    else if (ch === "\n") return j;
    else j++;
  }
  return src.length;
}

/** Scans template text from `i` to its closing backtick, or into a `${` substitution, which tokenizes as code. */
function templateEnd(src: string, i: number, substitutions: number[], out: Token[]): number {
  let j = i;
  while (j < src.length) {
    const ch = src[j];
    if (ch === "\\") j += 2;
    else if (ch === "`") {
      out.push({ kind: "template", text: src.slice(i, j), closes: true });
      return j + 1;
    } else if (ch === "$" && src[j + 1] === "{") {
      substitutions.push(0);
      out.push({ kind: "template", text: src.slice(i, j), closes: false });
      return j + 2;
    } else j++;
  }
  return src.length;
}

function regexMayStart(prev: Token | undefined): boolean {
  if (!prev) return true;
  if (prev.kind === "word") return BEFORE_REGEX.has(prev.text);
  if (prev.kind !== "punct") return false;
  // `</` closes a JSX tag
  return ![")", "]", "}", "<"].includes(prev.text);
}

/** Past a regular expression's flags; a line break before its closing slash means it was a division after all. */
function regexEnd(src: string, i: number): number {
  let j = i + 1;
  let inClass = false;
  while (j < src.length) {
    const ch = src[j];
    if (ch === "\\") j += 2;
    else if (ch === "\n") return i + 1;
    else if (ch === "[" || ch === "]") {
      inClass = ch === "[";
      j++;
    }
    else if (ch === "/" && !inClass) {
      j++;
      while (j < src.length && isIdentPart(src.charCodeAt(j))) j++;
      return j;
    } else j++;
  }
  return i + 1;
}

// ---- resolving specifiers ----

type Resolver = ((from: string, specifier: string) => string | null) & {
  /** every file a template specifier, its substitutions written `${}`, can name */
  template: (from: string, specifier: string) => string[];
};

/** Stands for a template substitution while a template specifier is mapped to paths. */
const SUBSTITUTION = "\u0000";

/** Resolves relative specifiers, tsconfig `paths` aliases and `baseUrl` imports to files in `files`. */
export function resolverFor(root: string, files: Set<string>): Resolver {
  const { baseUrl, paths } = compilerPaths(root);
  const aliases = Object.entries(paths).map(([pattern, targets]) => ({ pattern, star: pattern.indexOf("*"), targets }));
  /** The paths a specifier may name, in the order TypeScript tries them, before extensions and index files. */
  const candidates = (from: string, specifier: string): string[] => {
    if (specifier.startsWith("./") || specifier.startsWith("../") || specifier === "." || specifier === "..") {
      return [path.posix.join(path.posix.dirname(from), specifier)];
    }
    if (specifier.startsWith("/")) return [];
    const aliased = aliases.flatMap(({ pattern, star, targets }) => {
      const rest = aliasMatch(specifier, pattern, star);
      return rest === null ? [] : targets.map((target) => path.posix.join(baseUrl ?? "", target.replace("*", rest)));
    });
    return [...aliased, ...(baseUrl !== null ? [path.posix.join(baseUrl, specifier)] : [])];
  };
  const resolve = (from: string, specifier: string): string | null => {
    for (const candidate of candidates(from, specifier)) {
      const found = firstFile(path.posix.normalize(candidate), files);
      if (found) return found;
    }
    return null;
  };
  // A template names files only below a folder its static text fixes, as a bundler reads one.
  const template = (from: string, specifier: string): string[] => {
    const found = new Set<string>();
    for (const candidate of candidates(from, specifier.replaceAll("${}", SUBSTITUTION))) {
      const fixed = path.posix.normalize(candidate);
      const folder = fixed.slice(0, fixed.indexOf(SUBSTITUTION));
      if (!folder.endsWith("/") || folder.startsWith("..")) continue;
      const fits = new RegExp(`^${fixed.split(SUBSTITUTION).map(escapeRegex).join(".+")}(?:/index)?(?:${RESOLVE_EXTENSIONS.map(escapeRegex).join("|")})?$`);
      for (const f of files) if (f.startsWith(folder) && fits.test(f)) found.add(f);
    }
    return [...found].sort();
  };
  return Object.assign(resolve, { template });
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** What `*` stands for when `specifier` fits `pattern`, "" for an exact pattern, or null when it doesn't fit. */
function aliasMatch(specifier: string, pattern: string, star: number): string | null {
  if (star < 0) return specifier === pattern ? "" : null;
  const prefix = pattern.slice(0, star);
  const suffix = pattern.slice(star + 1);
  if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix) || specifier.length < prefix.length + suffix.length) return null;
  return specifier.slice(prefix.length, specifier.length - suffix.length);
}

const RESOLVE_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"];
const JS_TO_TS: Record<string, string[]> = { ".js": [".ts", ".tsx"], ".jsx": [".tsx"], ".mjs": [".mts"], ".cjs": [".cts"] };

/** The file a module path names: itself, its TypeScript twin for a `.js` specifier, with an extension, or its index. */
function firstFile(base: string, files: Set<string>): string | null {
  if (base.startsWith("..")) return null;
  if (files.has(base)) return base;
  const ext = path.posix.extname(base);
  for (const twin of JS_TO_TS[ext] ?? []) if (files.has(base.slice(0, -ext.length) + twin)) return base.slice(0, -ext.length) + twin;
  for (const e of RESOLVE_EXTENSIONS) if (files.has(base + e)) return base + e;
  for (const e of RESOLVE_EXTENSIONS) if (files.has(`${base}/index${e}`)) return `${base}/index${e}`;
  return null;
}

/**
 * `baseUrl` and `paths` from the root tsconfig.json (or jsconfig.json) and the configs it extends, relative to the
 * root. `paths` targets resolve from `baseUrl`, or from the config that sets them when there is none.
 */
function compilerPaths(root: string): { baseUrl: string | null; paths: Record<string, string[]> } {
  let baseUrl: string | null = null;
  let paths: Record<string, string[]> | null = null;
  let pathsBase = "";
  const seen = new Set<string>();
  let file: string | null = ["tsconfig.json", "jsconfig.json"].find((f) => fs.existsSync(path.join(root, f))) ?? null;
  while (file && !seen.has(file)) {
    seen.add(file);
    const config = readJsonc(path.join(root, file)) as { extends?: unknown; compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> } } | null;
    const dir = path.posix.dirname(file);
    const options = config?.compilerOptions ?? {};
    if (baseUrl === null && typeof options.baseUrl === "string") baseUrl = path.posix.join(dir, options.baseUrl);
    if (paths === null && options.paths) {
      paths = options.paths;
      pathsBase = dir;
    }
    file = typeof config?.extends === "string" && config.extends.startsWith(".") ? path.posix.join(dir, config.extends.endsWith(".json") ? config.extends : `${config.extends}.json`) : null;
  }
  if (paths && baseUrl === null) return { baseUrl: null, paths: rebase(paths, pathsBase) };
  return { baseUrl, paths: paths ?? {} };
}

/** Joins each `paths` target to `dir`, for a config with `paths` and no `baseUrl`. */
function rebase(paths: Record<string, string[]>, dir: string): Record<string, string[]> {
  return Object.fromEntries(Object.entries(paths).map(([k, targets]) => [k, targets.map((t) => path.posix.join(dir, t))]));
}

function readJsonc(file: string): unknown {
  try {
    return parseJsonc(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

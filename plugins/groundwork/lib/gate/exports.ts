// The exports a module offers its callers, each with the signature a caller depends on, so two versions of a
// module can be compared by what their callers would notice.
import { parse } from "@typescript-eslint/parser";
import type { TSESTree } from "@typescript-eslint/types";

/** One export and the signature callers call it by; a type or plain value has an empty signature. */
export interface ExportShape {
  name: string;
  /** as people read it, such as `(id: string, opts?: Options): Promise<Row>` */
  signature: string;
  /** the signature without parameter names or spacing: what a caller depends on; null when another module defines it */
  key: string | null;
}

/** The entry standing for every name an `export * from` passes on. */
const STAR = "*";

/** An export whose callers may break: its signature at the base, and at head (null once removed). */
export interface ChangedExport {
  name: string;
  was: string;
  now: string | null;
}

type Callable = TSESTree.FunctionLike | TSESTree.TSFunctionType | TSESTree.ClassDeclaration | TSESTree.ClassExpression;

const NOT_CALLABLE = { signature: "", key: "" };
const DEFINED_ELSEWHERE = { signature: "", key: null };

/**
 * The exports `before` had that `after` removed or whose signature it changed. An export passed on from another
 * module, on either side, is that module's to judge.
 */
export function changedExports(before: Map<string, ExportShape>, after: Map<string, ExportShape>): ChangedExport[] {
  const out: ChangedExport[] = [];
  for (const [name, was] of before) {
    const now = after.get(name) ?? after.get(STAR);
    if (was.key === null || now?.key === null) continue;
    if (!now) out.push({ name, was: was.signature, now: null });
    else if (now.key !== was.key) out.push({ name, was: was.signature, now: now.signature });
  }
  return out;
}

/**
 * A module's exports by exported name, `default` included; null when the source does not parse. A function's
 * signature is its type parameters, parameters and declared return type; a class's is its constructor's. An export
 * passed on from another module has a null key, and `*` stands for the names an `export * from` passes on.
 */
export function exportShapes(source: string, file: string): Map<string, ExportShape> | null {
  let program: TSESTree.Program;
  try {
    program = parse(source, { range: true, jsx: !/\.[cm]?ts$/.test(file) }) as TSESTree.Program;
  } catch {
    return null;
  }
  const locals = new Map<string, Callable[]>();
  const imported = new Set<string>();
  const exported = new Map<string, string | Callable | null>();
  const elsewhere = new Set<string>();
  const declare = (decl: TSESTree.Node, exportedToo: boolean) => {
    for (const [name, callable] of declaredNames(decl)) {
      if (callable) locals.set(name, [...(locals.get(name) ?? []), callable]);
      if (exportedToo) exported.set(name, name);
    }
  };
  for (const node of program.body) {
    if (node.type === "ImportDeclaration") for (const spec of node.specifiers) imported.add(spec.local.name);
    else if (node.type === "ExportAllDeclaration") elsewhere.add(node.exported ? nameOf(node.exported) : STAR);
    else if (node.type === "ExportNamedDeclaration") {
      if (node.declaration) declare(node.declaration, true);
      else if (node.source) for (const spec of node.specifiers) elsewhere.add(nameOf(spec.exported));
      else for (const spec of node.specifiers) exported.set(nameOf(spec.exported), nameOf(spec.local));
    } else if (node.type === "ExportDefaultDeclaration") {
      const d = node.declaration;
      if (d.type === "Identifier") exported.set("default", d.name);
      else if (isCallable(d)) {
        exported.set("default", d);
        if ((d.type === "FunctionDeclaration" || d.type === "ClassDeclaration") && d.id) declare(d, false);
      } else exported.set("default", null);
    } else declare(node, false);
  }
  const shapes = new Map<string, ExportShape>();
  for (const [name, target] of exported) {
    if (typeof target === "string" && imported.has(target)) elsewhere.add(name);
    const callables = typeof target === "string" ? (locals.get(target) ?? []) : target ? [target] : [];
    shapes.set(name, { name, ...shapeOf(source, callables) });
  }
  for (const name of elsewhere) shapes.set(name, { name, ...DEFINED_ELSEWHERE });
  return shapes;
}

/** The names a top-level declaration binds, each with the callable it binds when it binds one. */
function declaredNames(decl: TSESTree.Node): [string, Callable | null][] {
  switch (decl.type) {
    case "FunctionDeclaration":
    case "TSDeclareFunction":
    case "ClassDeclaration":
      return decl.id ? [[decl.id.name, decl]] : [];
    case "VariableDeclaration":
      return decl.declarations.flatMap((d): [string, Callable | null][] => {
        if (d.id.type !== "Identifier") return [];
        if (d.init && isCallable(d.init)) return [[d.id.name, d.init]];
        const annotation = d.id.typeAnnotation?.typeAnnotation;
        return [[d.id.name, annotation?.type === "TSFunctionType" ? annotation : null]];
      });
    case "TSInterfaceDeclaration":
    case "TSTypeAliasDeclaration":
    case "TSEnumDeclaration":
      return [[decl.id.name, null]];
    case "TSModuleDeclaration":
      return decl.id.type === "Identifier" ? [[decl.id.name, null]] : [];
    default:
      return [];
  }
}

function isCallable(node: TSESTree.Node): node is Callable {
  return ["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression", "TSDeclareFunction", "ClassDeclaration", "ClassExpression"].includes(node.type);
}

const nameOf = (n: TSESTree.Identifier | TSESTree.StringLiteral) => (n.type === "Identifier" ? n.name : n.value);

/** The signature callers see: an overloaded function's overloads, a class's constructor, or nothing for a value. */
function shapeOf(source: string, callables: Callable[]): { signature: string; key: string } {
  if (!callables.length) return NOT_CALLABLE;
  const overloads = callables.filter((c) => c.type === "TSDeclareFunction");
  const parts = (overloads.length ? overloads : callables.slice(-1)).map((c) => callableSignature(source, c));
  return { signature: parts.map((p) => p.signature).join("; "), key: parts.map((p) => p.key).join(";") };
}

function callableSignature(source: string, c: Callable): { signature: string; key: string } {
  if (c.type === "ClassDeclaration" || c.type === "ClassExpression") {
    const ctor = c.body.body.find((m): m is TSESTree.MethodDefinition => m.type === "MethodDefinition" && m.kind === "constructor");
    const inner = ctor ? callableSignature(source, ctor.value) : { signature: "()", key: "()" };
    const generics = c.typeParameters ? text(source, c.typeParameters) : "";
    return { signature: `new ${generics}${inner.signature}`, key: `new${squash(generics)}${inner.key}` };
  }
  const generics = c.typeParameters ? text(source, c.typeParameters) : "";
  const params = c.params.map((p) => paramShape(source, p));
  const returns = c.returnType ? text(source, c.returnType.typeAnnotation) : "";
  return {
    signature: `${generics}(${params.map((p) => p.shown).join(", ")})${returns ? `: ${returns}` : ""}`,
    key: `${squash(generics)}(${params.map((p) => p.key).join(",")})${returns ? `:${squash(returns)}` : ""}`,
  };
}

/** A parameter as shown, and as compared: whether it is a rest, whether it is optional, and its type. */
function paramShape(source: string, p: TSESTree.Parameter): { shown: string; key: string } {
  if (p.type === "TSParameterProperty") return paramShape(source, p.parameter);
  if (p.type === "RestElement") return described(source, `...${bindingName(p.argument)}`, "", p.typeAnnotation);
  if (p.type === "AssignmentPattern") return described(source, bindingName(p.left), "?", (p.left as TSESTree.BindingName).typeAnnotation);
  return described(source, bindingName(p), p.optional ? "?" : "", p.typeAnnotation);
}

function described(source: string, name: string, optional: string, annotation: TSESTree.TSTypeAnnotation | undefined): { shown: string; key: string } {
  const type = annotation ? text(source, annotation.typeAnnotation) : "";
  const rest = name.startsWith("...") ? "..." : "";
  return { shown: `${name}${optional}${type ? `: ${type}` : ""}`, key: `${rest}${optional}${type ? `:${squash(type)}` : ""}` };
}

const bindingName = (n: TSESTree.Node) => (n.type === "Identifier" ? n.name : n.type === "ObjectPattern" ? "{}" : n.type === "ArrayPattern" ? "[]" : "_");

const text = (source: string, node: TSESTree.Node) => source.slice(node.range[0], node.range[1]).replace(/\s+/g, " ");

/** A type's text with spacing and separator style dropped, so reformatting it changes nothing. */
const squash = (type: string) => type.replace(/\s+/g, "").replace(/;/g, ",").replace(/,([}\]>)])/g, "$1");

/** Statements that exist only for the type checker: imports, type and interface declarations, and type-only exports. */
function typeOnlyStatement(node: TSESTree.ProgramStatement): boolean {
  switch (node.type) {
    case "ImportDeclaration":
    case "TSInterfaceDeclaration":
    case "TSTypeAliasDeclaration":
      return true;
    case "ExportNamedDeclaration":
      if (node.exportKind === "type") return true;
      return node.declaration !== null && node.declaration !== undefined && ["TSInterfaceDeclaration", "TSTypeAliasDeclaration"].includes(node.declaration.type);
    case "ExportAllDeclaration":
      return node.exportKind === "type";
    default:
      return false;
  }
}

/**
 * Whether a module holds only types: every statement is an import, a type alias, an interface or a type-only export,
 * so nothing of it runs and no runtime test can prove it. False when the source does not parse.
 */
export function isTypeOnly(source: string, file: string): boolean {
  let program: TSESTree.Program;
  try {
    program = parse(source, { range: true, jsx: !/\.[cm]?ts$/.test(file) }) as TSESTree.Program;
  } catch {
    return false;
  }
  return program.body.length > 0 && program.body.every(typeOnlyStatement);
}

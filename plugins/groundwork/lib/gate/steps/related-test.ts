// The relatedTest step: each changed source file needs a unit test that imports it, or a route that renders it
// mapped to an e2e spec. A linked file, such as SQL, counts as imported by the code naming its path, and an API route
// as imported by the code calling its URL, so a query reaches the screens that call its route.
import fs from "node:fs";
import path from "node:path";
import type { Failure } from "../check.ts";
import { DEFAULT_LINKED, changeGraph, importersOf, isCode, isRouteHandler } from "../imports.ts";
import { fileMatcher, testGlobs } from "../test-files.ts";
import { isTypeOnly } from "../exports.ts";
import type { ChangeStep } from "./index.ts";
import type { Change } from "../../diff.ts";
import type { Config } from "../../types.ts";

const DEFAULT_SOURCES = ["**"];
/** The test runners' own configs, which only running the tests proves. */
const RUNNER_CONFIGS = ["**/{jest,vitest,playwright}.config.{ts,mts,cts,js,mjs,cjs}", "**/*.d.ts"];
const DEFAULT_DEPTH = 2;
/** How many of a file's routes a failure names. */
const ROUTES_NAMED = 3;

/** A Next.js route a file reaches: the route file, its URL path, and the imports between them. */
interface ReachedRoute {
  file: string;
  route: string;
  distance: number;
}

/** One `gate.relatedTest.routes` entry that matches a route, with the spec files its globs find. */
interface RouteMapping {
  pattern: string;
  globs: string[];
  specs: string[];
}

export const relatedTest: ChangeStep = async ({ checkout, cfg, change }) => {
  const settings = cfg.gate?.relatedTest ?? {};
  const isTest = fileMatcher(testGlobs(cfg));
  const isSource = fileMatcher(settings.sources ?? DEFAULT_SOURCES);
  const isRunnerConfig = fileMatcher(RUNNER_CONFIGS);
  const isLinked = fileMatcher(settings.linked ?? DEFAULT_LINKED);
  const code = change.files.filter((f) => (isCode(f) || isLinked(f)) && isSource(f) && !isTest(f) && fs.existsSync(path.join(checkout, f)));
  // No runtime test can prove a runner's config or a module of types alone; running the tests and typecheck do.
  const unprovable = code.filter((f) => isCode(f) && (isRunnerConfig(f) || isTypeOnly(fs.readFileSync(path.join(checkout, f), "utf8"), f)));
  const graph = changeGraph(checkout, change, settings.linked);
  // A linked file no code names by path, such as SQL loaded from a computed path, has nothing to tie it to a test.
  const unnamed = code.filter((f) => !isCode(f) && !graph.importers.get(f)?.some((e) => e.link === "file"));
  const sources = code.filter((f) => !unprovable.includes(f) && !unnamed.includes(f));
  if (!sources.length) {
    if (unprovable.length) return { skipped: `no runtime test proves ${unprovable.join(", ")}: runner configs and type-only modules are proven by running the tests and by typecheck` };
    return { skipped: unnamed.length ? `no code names ${unnamed.join(", ")} by its path, so nothing ties it to a test` : "no changed source file" };
  }
  const depth = settings.depth ?? DEFAULT_DEPTH;
  const mappingsOf = routeMappings(settings.routes ?? {}, [...graph.files]);
  const failures: Failure[] = [];
  for (const file of sources) {
    // A unit test runs the code loading a linked file, but never the route a component calls: it stubs the request.
    const loaded = importersOf(graph, file, { depth, links: "file" });
    const unitTested = [...loaded].some(([importer]) => isTest(importer));
    if (unitTested) continue;
    const routes = routesReaching(file, importersOf(graph, file, { links: true }));
    const e2eTested = routes.some((r) => mappingsOf(r.route).some((m) => m.specs.length));
    if (e2eTested) continue;
    failures.push(missingTest(file, depth, routes, mappingsOf, isCode(file) ? null : nearest(loaded)));
  }
  return failures;
};

/**
 * The e2e specs a change reaches: each changed spec file, and every spec `gate.relatedTest.routes` maps to the
 * screens a changed code file renders on. Those are the routes nearest the file, fewest imports away, so a helper a
 * page imports and the root layout also reaches runs the page's specs; `gate.e2eReach: "all"` takes every route that
 * renders it. Empty when the change touches no screen, such as a change to prose alone.
 */
export function specsReached(checkout: string, cfg: Config, change: Change): string[] {
  const specDir = (cfg.e2e?.specDir ?? "e2e").replace(/\/$/, "");
  const isSpec = (f: string) => f.startsWith(`${specDir}/`) && /\.spec\.[cm]?[jt]sx?$/.test(f);
  const out = new Set(change.files.filter((f) => isSpec(f) && fs.existsSync(path.join(checkout, f))));
  const isTest = fileMatcher(testGlobs(cfg));
  const isLinked = fileMatcher(cfg.gate?.relatedTest?.linked ?? DEFAULT_LINKED);
  const code = change.files.filter((f) => (isCode(f) || isLinked(f)) && !isTest(f) && fs.existsSync(path.join(checkout, f)));
  if (code.length) {
    const graph = changeGraph(checkout, change, cfg.gate?.relatedTest?.linked);
    const mappingsOf = routeMappings(cfg.gate?.relatedTest?.routes ?? {}, [...graph.files]);
    const all = cfg.gate?.e2eReach === "all";
    for (const file of code) {
      // Screens only: an API route renders nothing, so the screens calling it stand for it.
      const routes = routesReaching(file, importersOf(graph, file, { links: true })).filter((r) => !isRouteHandler(r.file));
      const nearest = all ? routes : routes.filter((r) => r.distance === routes[0]?.distance);
      for (const r of nearest) for (const m of mappingsOf(r.route)) for (const s of m.specs) out.add(s);
    }
  }
  return [...out].sort();
}

/** The routes rendering `file`: itself when it is a route file, then each route file importing it, nearest first. */
function routesReaching(file: string, importers: Map<string, number>): ReachedRoute[] {
  const candidates: [string, number][] = [[file, 0], ...[...importers].sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))];
  const seen = new Set<string>();
  const out: ReachedRoute[] = [];
  for (const [candidate, distance] of candidates) {
    const route = routeOf(candidate);
    if (route === null || seen.has(route)) continue;
    seen.add(route);
    out.push({ file: candidate, route, distance });
  }
  return out;
}

const APP_ROUTE = /^(?:src\/)?app\/(?:(.*)\/)?(?:page|layout|route)\.[cm]?[jt]sx?$/;
const PAGES_ROUTE = /^(?:src\/)?pages\/(.*)\.[cm]?[jt]sx?$/;

/**
 * The URL path a Next.js route file serves, such as /sr/[sr_id]/info, or null for any other file. Route groups and
 * parallel slots add no segment, a private `_folder` holds no routes, and pages/_app and its kin wrap every page.
 */
export function routeOf(file: string): string | null {
  const app = APP_ROUTE.exec(file);
  if (app) {
    const segments = (app[1] ?? "").split("/").filter((s) => s && !/^\(.*\)$/.test(s) && !s.startsWith("@"));
    return segments.some((s) => s.startsWith("_")) ? null : `/${segments.join("/")}`;
  }
  const pages = PAGES_ROUTE.exec(file);
  if (!pages) return null;
  if (path.posix.basename(pages[1]).startsWith("_")) return "/";
  return `/${pages[1].replace(/(^|\/)index$/, "")}`;
}

/** Looks up the route map's entries for a route, each with the spec files its globs match among `files`. */
function routeMappings(routes: Record<string, string[]>, files: string[]): (route: string) => RouteMapping[] {
  const entries = Object.entries(routes).map(([pattern, globs]) => ({ pattern, globs, specs: files.filter(fileMatcher(globs)) }));
  return (route) => entries.filter((e) => routeMatches(route, e.pattern));
}

/** Whether a URL path fits a route pattern, where `*` stands for one segment, `**` for any number, and the rest is literal. */
export function routeMatches(route: string, pattern: string): boolean {
  const have = route.split("/").filter(Boolean);
  const want = pattern.split("/").filter(Boolean);
  const fits = (i: number, j: number): boolean => {
    if (j === want.length) return i === have.length;
    if (want[j] === "**") return fits(i, j + 1) || (i < have.length && fits(i + 1, j));
    return i < have.length && segmentFits(have[i], want[j]) && fits(i + 1, j + 1);
  };
  return fits(0, 0);
}

function segmentFits(segment: string, pattern: string): boolean {
  if (!pattern.includes("*")) return segment === pattern;
  const re = pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*");
  return new RegExp(`^${re}$`).test(segment);
}

/** The code file loading a linked file most directly, which a unit test imports to run it. */
function nearest(loaded: Map<string, number>): string | null {
  return [...loaded].filter(([f]) => isCode(f)).sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? null;
}

/**
 * The failure for an untested file, naming the test to add and the route mapping that would also satisfy it. A linked
 * file's test imports `loader`, the code that loads it.
 */
function missingTest(file: string, depth: number, routes: ReachedRoute[], mappingsOf: (route: string) => RouteMapping[], loader: string | null = null): Failure {
  const target = loader ?? file;
  const test = `${testBeside(target)} that imports ${target}${loader ? ", which loads it" : ""}`;
  const within = depth === 1 ? "directly" : `within ${depth} imports`;
  const failure = { rule: "relatedTest", file };
  if (!routes.length) return { ...failure, message: `no test imports ${file} ${within}, and no Next.js route renders it`, fix: `add ${test}` };
  const emptyMapping = routes.flatMap((r) => mappingsOf(r.route).map((m) => ({ route: r.route, ...m }))).find((m) => !m.specs.length);
  if (emptyMapping) {
    return {
      ...failure,
      message: `no test imports ${file} ${within}; its route ${emptyMapping.route} maps to ${emptyMapping.globs.join(", ")} in gate.relatedTest.routes, which matches no spec file`,
      fix: `add ${test}, or point gate.relatedTest.routes["${emptyMapping.pattern}"] at the spec that covers ${emptyMapping.route}`,
    };
  }
  const named = routes.slice(0, ROUTES_NAMED).map((r) => r.route);
  const more = routes.length > ROUTES_NAMED ? ` and ${routes.length - ROUTES_NAMED} more` : "";
  return {
    ...failure,
    message: `no test imports ${file} ${within}, and none of the routes reaching it (${named.join(", ")}${more}) maps to an e2e spec in gate.relatedTest.routes`,
    fix: `add ${test}, or map ${named[0]} in gate.relatedTest.routes to the e2e spec that covers it`,
  };
}

/** The unit test a file would have beside it: Button.tsx gets Button.test.tsx. */
function testBeside(file: string): string {
  const ext = path.posix.extname(file);
  return `${file.slice(0, -ext.length)}.test${ext}`;
}

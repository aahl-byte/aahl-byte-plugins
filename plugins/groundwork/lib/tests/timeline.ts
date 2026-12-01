// A test run's timeline: every suite, setup phase, module, test and step as a span, one JSON line each.
import fs from "node:fs";

/** The env var naming the timeline file; every process in a run appends its spans to it. */
export const TIMELINE_ENV = "GROUNDWORK_TIMELINE";

/**
 * What a span covers: the whole suite, setup outside any test, a test module (file), a test, a step
 * inside a test, a request the app's server handled (attrs.test names the test that sent it), or a
 * machine sample such as CPU.
 */
export type SpanCat = "suite" | "setup" | "module" | "test" | "step" | "server" | "sample";

/** The request header a test sets so the server's spans name it: the test span's id. */
export const TEST_HEADER = "x-groundwork-test";

/** One timed interval. Times are epoch milliseconds, so spans from any process line up. */
export interface Span {
  name: string;
  cat: SpanCat;
  start: number;
  end: number;
  id?: string;
  parent?: string;
  /** the runner's worker process, such as w3; a new process is a new worker */
  worker?: string;
  /** the parallel slot the worker ran in, reused when the runner restarts a worker */
  slot?: number;
  pid?: number;
  project?: string;
  file?: string;
  /** a step's category (hook, fixture, pw:api, expect, test.step) or a setup phase's kind */
  kind?: string;
  status?: string;
  attrs?: Record<string, string | number | boolean>;
}

/** The worker a process belongs to, from the env the runners set in their workers. */
export function currentWorker(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.TEST_WORKER_INDEX !== undefined) return `w${env.TEST_WORKER_INDEX}`;
  if (env.VITEST_POOL_ID !== undefined) return `v${env.VITEST_POOL_ID}`;
  if (env.JEST_WORKER_ID !== undefined) return `j${env.JEST_WORKER_ID}`;
  return undefined;
}

/** Appends one span to the run's timeline; does nothing outside a timed run. */
export function recordSpan(span: Span, env: NodeJS.ProcessEnv = process.env): void {
  const file = env[TIMELINE_ENV];
  if (!file) return;
  const worker = span.worker ?? currentWorker(env);
  fs.appendFileSync(file, `${JSON.stringify({ ...span, pid: span.pid ?? process.pid, ...(worker ? { worker } : {}) })}\n`);
}

/** Runs `fn` and records how long it took as a setup span, however it ended. */
export function timed<T>(name: string, kind: string, fn: () => T): T {
  const start = Date.now();
  try {
    return fn();
  } finally {
    recordSpan({ name, cat: "setup", kind, start, end: Date.now() });
  }
}

export function readTimeline(file: string): Span[] {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Span);
}

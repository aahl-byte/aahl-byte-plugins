// Where a run's time went, from its timeline: setup against tests, worker churn and idle slots, steps by kind, and the slowest parts.
import type { Span } from "./timeline.ts";

const TOP = 10;

export interface Group {
  name: string;
  count: number;
  sumMs: number;
  medianMs: number;
}

export interface Profile {
  wallMs: number;
  /** from the suite's start to its first test starting: setup every test waits on */
  firstTestAtMs: number | null;
  /** from the last test ending to the suite's end: teardown */
  tailMs: number | null;
  tests: { count: number; sumMs: number; medianMs: number; p90Ms: number };
  /** worker processes started, and the parallel slots they ran in */
  workers: { processes: number; slots: number; firstTestMedianMs: number | null; laterTestMedianMs: number | null };
  /** test time spread evenly over the slots: the wall time the tests alone would take */
  idealWallMs: number | null;
  /** slot-milliseconds no test was running, between the first test and the last */
  idleSlotMs: number | null;
  setup: Group[];
  /** steps inside tests, grouped by what they are: Navigate, Click, Expect, a named fixture, a hook */
  steps: Group[];
  /** test modules' own phases, for runners that report them */
  modulePhases: Group[];
  projects: (Group & { startMs: number; endMs: number })[];
  slowestTests: { name: string; file?: string; project?: string; ms: number }[];
  slowestFiles: Group[];
}

/** Profiles one run's spans. The suite span, when present, sets the run's start and end. */
export function profile(spans: Span[]): Profile {
  const suite = spans.find((s) => s.cat === "suite");
  const tests = spans.filter((s) => s.cat === "test" && s.status !== "skipped");
  const start = suite?.start ?? Math.min(...spans.map((s) => s.start));
  const end = suite?.end ?? Math.max(...spans.map((s) => s.end));
  const ms = (s: Span) => s.end - s.start;
  const durs = tests.map(ms).sort((a, b) => a - b);

  const slots = new Set(tests.map((t) => t.slot ?? t.worker).filter((x) => x !== undefined));
  const processes = new Set(tests.map((t) => t.worker).filter(Boolean));
  const firstOfWorker = new Map<string, Span>();
  for (const t of [...tests].sort((a, b) => a.start - b.start)) if (t.worker && !firstOfWorker.has(t.worker)) firstOfWorker.set(t.worker, t);
  const firsts = [...firstOfWorker.values()];
  const laters = tests.filter((t) => !firsts.includes(t));

  const firstTest = tests.length ? Math.min(...tests.map((t) => t.start)) : null;
  const lastTest = tests.length ? Math.max(...tests.map((t) => t.end)) : null;
  const sumMs = durs.reduce((a, b) => a + b, 0);
  const slotCount = slots.size || null;

  return {
    wallMs: end - start,
    firstTestAtMs: firstTest === null ? null : firstTest - start,
    tailMs: lastTest === null ? null : end - lastTest,
    tests: { count: tests.length, sumMs, medianMs: median(durs), p90Ms: durs[Math.floor(durs.length * 0.9)] ?? 0 },
    workers: {
      processes: processes.size,
      slots: slots.size,
      firstTestMedianMs: firsts.length ? median(firsts.map(ms)) : null,
      laterTestMedianMs: laters.length ? median(laters.map(ms)) : null,
    },
    idealWallMs: slotCount ? Math.round(sumMs / slotCount) : null,
    idleSlotMs: slotCount && firstTest !== null && lastTest !== null ? slotCount * (lastTest - firstTest) - sumMs : null,
    setup: groups(spans.filter((s) => s.cat === "setup"), (s) => s.name),
    steps: groups(spans.filter((s) => s.cat === "step"), stepGroup),
    modulePhases: modulePhases(spans.filter((s) => s.cat === "module")),
    projects: projects(tests, start),
    slowestTests: [...tests]
      .sort((a, b) => ms(b) - ms(a))
      .slice(0, TOP)
      .map((t) => ({ name: t.name, ...(t.file ? { file: t.file } : {}), ...(t.project ? { project: t.project } : {}), ms: ms(t) })),
    slowestFiles: groups(tests, (t) => t.file ?? "?").slice(0, TOP),
  };
}

/**
 * The group a step counts under: fixtures and hooks by name; actions and expects by their verb, so
 * every navigation, click or assertion adds up together whatever it targeted.
 */
function stepGroup(s: Span): string {
  if (s.kind === "fixture" || s.kind === "hook") return `${s.kind}: ${s.name}`;
  if (s.kind === "pw:api" || s.kind === "expect") return `${s.kind}: ${verb(s.name)}`;
  return `${s.kind ?? "step"}: ${s.name}`;
}

/** The leading word of an action's title, or the matcher of an expect: Navigate, Click, Expect "toHaveText". */
function verb(title: string): string {
  const expect = /^(Expect(?: poll)?)\s+"([^"]+)"/.exec(title) ?? /^(Expect)\s+(\S+)/.exec(title);
  if (expect) return `${expect[1]} ${expect[2]}`;
  return title.split(/[\s(]/)[0];
}

function modulePhases(modules: Span[]): Group[] {
  const phases = ["environmentSetupMs", "prepareMs", "collectMs", "setupMs", "testsMs"];
  return phases
    .map((p) => {
      const values = modules.map((m) => Number(m.attrs?.[p] ?? 0)).sort((a, b) => a - b);
      return { name: p.replace(/Ms$/, ""), count: values.length, sumMs: values.reduce((a, b) => a + b, 0), medianMs: median(values) };
    })
    .filter((g) => g.count > 0);
}

/** Each project's tests, with when it ran relative to the run's start. */
function projects(tests: Span[], runStart: number): Profile["projects"] {
  const by = new Map<string, Span[]>();
  for (const t of tests) by.set(t.project ?? "", [...(by.get(t.project ?? "") ?? []), t]);
  return [...by.entries()]
    .filter(([name]) => name)
    .map(([name, ts]) => ({
      ...group(name, ts),
      startMs: Math.min(...ts.map((t) => t.start)) - runStart,
      endMs: Math.max(...ts.map((t) => t.end)) - runStart,
    }))
    .sort((a, b) => a.startMs - b.startMs);
}

function groups(spans: Span[], key: (s: Span) => string): Group[] {
  const by = new Map<string, Span[]>();
  for (const s of spans) by.set(key(s), [...(by.get(key(s)) ?? []), s]);
  return [...by.entries()].map(([name, ss]) => group(name, ss)).sort((a, b) => b.sumMs - a.sumMs);
}

function group(name: string, spans: Span[]): Group {
  const durs = spans.map((s) => s.end - s.start).sort((a, b) => a - b);
  return { name, count: spans.length, sumMs: Math.round(durs.reduce((a, b) => a + b, 0)), medianMs: Math.round(median(durs)) };
}

function median(sorted: number[]): number {
  const xs = [...sorted].sort((a, b) => a - b);
  return xs.length ? xs[Math.floor(xs.length / 2)] : 0;
}

/** The profile as a person reads it: the split of the wall time first, then where each part went. */
export function describeProfile(suite: string, p: Profile): string {
  const s = (ms: number | null) =>
    ms === null ? "?" : ms >= 10_000 ? `${Math.round(ms / 1000)}s` : ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
  const row = (g: Group) => `  ${s(g.sumMs).padStart(6)}  ${String(g.count).padStart(5)}x  median ${String(g.medianMs).padStart(5)}ms  ${g.name}`;
  const lines = [
    `${suite}: ${s(p.wallMs)} wall, ${p.tests.count} tests over ${p.workers.slots || "?"} slots (${p.workers.processes} worker processes)`,
    `  before the first test  ${s(p.firstTestAtMs)}`,
    `  tests                  ${s(p.tests.sumMs)} of test time; ${s(p.idealWallMs)} if spread evenly over the slots`,
    `  idle slots             ${s(p.idleSlotMs)} of slot time with no test running`,
    `  after the last test    ${s(p.tailMs)}`,
    `  test median ${p.tests.medianMs}ms, p90 ${p.tests.p90Ms}ms; a worker's first test ${p.workers.firstTestMedianMs ?? "?"}ms, later ones ${p.workers.laterTestMedianMs ?? "?"}ms`,
  ];
  if (p.projects.length)
    lines.push("", "projects, in the order they ran", ...p.projects.map((g) => `${row(g)}  (+${s(g.startMs)} to +${s(g.endMs)})`));
  if (p.setup.length) lines.push("", "setup outside tests", ...p.setup.slice(0, TOP).map(row));
  if (p.steps.length) lines.push("", "inside tests, by step", ...p.steps.slice(0, 15).map(row));
  if (p.modulePhases.length) lines.push("", "test modules, by phase", ...p.modulePhases.map(row));
  lines.push("", "slowest files", ...p.slowestFiles.map(row));
  lines.push("", "slowest tests", ...p.slowestTests.map((t) => `  ${s(t.ms).padStart(6)}  ${t.name}${t.project ? ` [${t.project}]` : ""}${t.file ? ` (${t.file})` : ""}`));
  return lines.join("\n");
}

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
  /** slotsMeasured is false when the runner names no workers and slots is the peak number of modules or tests running at once */
  workers: { processes: number; slots: number; slotsMeasured: boolean; firstTestMedianMs: number | null; laterTestMedianMs: number | null };
  /** busy time spread evenly over the slots: tests, or for a runner that reports modules, each module's setup, collect and tests */
  idealWallMs: number | null;
  /** slot-milliseconds no test was running, between the first test and the last */
  idleSlotMs: number | null;
  setup: Group[];
  /** steps inside tests by their own time, without the steps nested in them, grouped by what they are: Navigate, Click, Expect, a named fixture, a hook */
  steps: Group[];
  /** test modules' own phases, for runners that report them */
  modulePhases: Group[];
  projects: (Group & { startMs: number; endMs: number })[];
  slowestTests: { name: string; file?: string; project?: string; ms: number }[];
  slowestFiles: Group[];
  /** tests that timed out, and passing tests that used at least half their timeout */
  timeouts: { timedOut: number; near: { name: string; ms: number; timeoutMs: number }[] };
  /** the machine's CPU over the run, from the run's samples; null when none were taken */
  cpu: { cores: number; meanBusyPct: number; peakBusyPct: number; shareOfRunAbove90Pct: number } | null;
  /** server requests by name, and the share of test time the server spent on requests tests sent */
  server: { requests: Group[]; serverMsInTests: number; shareOfTestTime: number } | null;
}

/** Profiles one run's spans. The suite span, when present, sets the run's start and end. */
export function profile(spans: Span[]): Profile {
  const suite = spans.find((s) => s.cat === "suite");
  const tests = spans.filter((s) => s.cat === "test" && s.status !== "skipped");
  const start = suite?.start ?? Math.min(...spans.map((s) => s.start));
  const end = suite?.end ?? Math.max(...spans.map((s) => s.end));
  const ms = (s: Span) => s.end - s.start;
  const durs = tests.map(ms).sort((a, b) => a - b);

  const named = new Set(tests.map((t) => t.slot ?? t.worker).filter((x) => x !== undefined));
  const modules = spans.filter((s) => s.cat === "module");
  const slotCount = named.size || peakConcurrency(modules.length ? modules : tests) || null;
  const processes = new Set(tests.map((t) => t.worker).filter(Boolean));
  const firstOfWorker = new Map<string, Span>();
  for (const t of [...tests].sort((a, b) => a.start - b.start)) if (t.worker && !firstOfWorker.has(t.worker)) firstOfWorker.set(t.worker, t);
  const firsts = [...firstOfWorker.values()];
  const laters = tests.filter((t) => !firsts.includes(t));

  const firstTest = tests.length ? Math.min(...tests.map((t) => t.start)) : null;
  const lastTest = tests.length ? Math.max(...tests.map((t) => t.end)) : null;
  const sumMs = durs.reduce((a, b) => a + b, 0);
  const busyMs = modules.length ? modules.reduce((n, m) => n + moduleBusy(m), 0) : sumMs;
  const windowStart = modules.length ? Math.min(...modules.map((m) => m.start)) : firstTest;
  const windowEnd = modules.length ? Math.max(...modules.map((m) => m.end)) : lastTest;

  return {
    wallMs: end - start,
    firstTestAtMs: firstTest === null ? null : firstTest - start,
    tailMs: lastTest === null ? null : end - lastTest,
    tests: { count: tests.length, sumMs, medianMs: median(durs), p90Ms: durs[Math.floor(durs.length * 0.9)] ?? 0 },
    workers: {
      processes: processes.size,
      slots: slotCount ?? 0,
      slotsMeasured: named.size > 0,
      firstTestMedianMs: firsts.length ? median(firsts.map(ms)) : null,
      laterTestMedianMs: laters.length ? median(laters.map(ms)) : null,
    },
    idealWallMs: slotCount ? Math.round(busyMs / slotCount) : null,
    idleSlotMs: slotCount && windowStart !== null && windowEnd !== null ? Math.max(0, slotCount * (windowEnd - windowStart) - busyMs) : null,
    setup: groups(spans.filter((s) => s.cat === "setup"), (s) => s.name),
    steps: groups(selfTimes(spans.filter((s) => s.cat === "step")), stepGroup),
    modulePhases: modulePhases(spans.filter((s) => s.cat === "module")),
    projects: projects(tests, start),
    slowestTests: [...tests]
      .sort((a, b) => ms(b) - ms(a))
      .slice(0, TOP)
      .map((t) => ({ name: t.name, ...(t.file ? { file: t.file } : {}), ...(t.project ? { project: t.project } : {}), ms: ms(t) })),
    slowestFiles: groups(tests, (t) => t.file ?? "?").slice(0, TOP),
    timeouts: timeoutsOf(spans.filter((s) => s.cat === "test")),
    cpu: cpuOf(spans.filter((s) => s.cat === "sample" && s.name === "cpu")),
    server: serverOf(spans.filter((s) => s.cat === "server"), new Set(tests.map((t) => t.id).filter((x): x is string => !!x)), sumMs),
  };
}

const NEAR_TIMEOUT = 0.5;

function timeoutsOf(tests: Span[]): Profile["timeouts"] {
  const near = tests
    .filter((t) => t.status !== "timedOut" && Number(t.attrs?.timeoutMs) > 0 && t.end - t.start >= NEAR_TIMEOUT * Number(t.attrs?.timeoutMs))
    .map((t) => ({ name: t.name, ms: t.end - t.start, timeoutMs: Number(t.attrs?.timeoutMs) }))
    .sort((a, b) => b.ms / b.timeoutMs - a.ms / a.timeoutMs)
    .slice(0, TOP);
  return { timedOut: tests.filter((t) => t.status === "timedOut").length, near };
}

function cpuOf(samples: Span[]): Profile["cpu"] {
  if (!samples.length) return null;
  const busy = samples.map((s) => Number(s.attrs?.cpuBusyPct ?? 0));
  const weight = samples.map((s) => s.end - s.start);
  const total = weight.reduce((a, b) => a + b, 0) || 1;
  return {
    cores: Number(samples[0].attrs?.cores ?? 0),
    meanBusyPct: Math.round(busy.reduce((n, b, i) => n + b * weight[i], 0) / total),
    peakBusyPct: Math.max(...busy),
    shareOfRunAbove90Pct: Math.round((100 * busy.reduce((n, b, i) => n + (b > 90 ? weight[i] : 0), 0)) / total),
  };
}

function serverOf(requests: Span[], testIds: Set<string>, testMs: number): Profile["server"] {
  if (!requests.length) return null;
  const inTests = requests.filter((r) => testIds.has(String(r.attrs?.test ?? "")));
  const serverMsInTests = inTests.reduce((n, r) => n + (r.end - r.start), 0);
  return { requests: groups(requests, (r) => r.name).slice(0, TOP), serverMsInTests, shareOfTestTime: testMs ? Math.round((100 * serverMsInTests) / testMs) : 0 };
}

/** Each step shortened to its own time: its duration less its children's, so nested steps count once. */
function selfTimes(steps: Span[]): Span[] {
  const children = new Map<string, number>();
  for (const s of steps) if (s.parent) children.set(s.parent, (children.get(s.parent) ?? 0) + (s.end - s.start));
  return steps.map((s) => ({ ...s, end: s.start + Math.max(0, s.end - s.start - (s.id ? (children.get(s.id) ?? 0) : 0)) }));
}

/** A module's busy time: its span, or the sum of its reported phases when those run outside the span. */
function moduleBusy(m: Span): number {
  const phases = ["environmentSetupMs", "prepareMs", "collectMs", "setupMs", "testsMs"].reduce((n, k) => n + Number(m.attrs?.[k] ?? 0), 0);
  return Math.max(m.end - m.start, phases);
}

/** The most spans running at once: the slots a runner used when its spans do not name them. */
function peakConcurrency(spans: Span[]): number {
  const edges = spans.flatMap((s) => [[s.start, 1] as const, [s.end, -1] as const]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let now = 0;
  let peak = 0;
  for (const [, d] of edges) peak = Math.max(peak, (now += d));
  return peak;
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
    `${suite}: ${s(p.wallMs)} wall, ${p.tests.count} tests over ${p.workers.slots || "?"} slots` +
      (p.workers.slotsMeasured ? ` (${p.workers.processes} worker processes)` : " (peak concurrency; the runner names no workers)"),
    `  before the first test  ${s(p.firstTestAtMs)}`,
    `  tests                  ${s(p.tests.sumMs)} of test time; ${s(p.idealWallMs)} of work if spread evenly over the slots`,
    `  idle slots             ${s(p.idleSlotMs)} of slot time with no test running`,
    `  after the last test    ${s(p.tailMs)}`,
    `  test median ${p.tests.medianMs}ms, p90 ${p.tests.p90Ms}ms` +
      (p.workers.firstTestMedianMs === null ? "" : `; a worker's first test ${p.workers.firstTestMedianMs}ms, later ones ${p.workers.laterTestMedianMs ?? "?"}ms`),
  ];
  if (p.cpu)
    lines.push(
      `  cpu                    mean ${p.cpu.meanBusyPct}% busy of ${p.cpu.cores} cores, peak ${p.cpu.peakBusyPct}%, above 90% for ${p.cpu.shareOfRunAbove90Pct}% of the run`,
    );
  if (p.timeouts.timedOut || p.timeouts.near.length)
    lines.push(
      `  timeouts               ${p.timeouts.timedOut} timed out; ${p.timeouts.near.length} passed using half their timeout or more`,
      ...p.timeouts.near.map((t) => `    ${s(t.ms).padStart(6)} of ${s(t.timeoutMs)}  ${t.name}`),
    );
  if (p.projects.length)
    lines.push("", "projects, in the order they ran", ...p.projects.map((g) => `${row(g)}  (+${s(g.startMs)} to +${s(g.endMs)})`));
  if (p.setup.length) lines.push("", "setup outside tests", ...p.setup.slice(0, TOP).map(row));
  if (p.steps.length) lines.push("", "inside tests, by step (own time, nested steps counted once)", ...p.steps.slice(0, 15).map(row));
  if (p.server)
    lines.push("", `server requests (${s(p.server.serverMsInTests)} inside tests, ${p.server.shareOfTestTime}% of test time)`, ...p.server.requests.map(row));
  if (p.modulePhases.length) lines.push("", "test modules, by phase", ...p.modulePhases.map(row));
  lines.push("", "slowest files", ...p.slowestFiles.map(row));
  lines.push("", "slowest tests", ...p.slowestTests.map((t) => `  ${s(t.ms).padStart(6)}  ${t.name}${t.project ? ` [${t.project}]` : ""}${t.file ? ` (${t.file})` : ""}`));
  return lines.join("\n");
}

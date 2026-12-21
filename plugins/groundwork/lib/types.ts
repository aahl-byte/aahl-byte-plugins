// The types every runner harness and job shares: the world it runs in (io), the config, the round's records and rh.

export interface RunOptions {
  cwd?: string;
  /** added to the process's env; an undefined value removes that variable */
  env?: Record<string, string | undefined>;
  stdin?: string;
  timeoutMs?: number;
  logFile?: string;
}

export interface RunResult {
  exit: number | null;
  stdout: string;
  stderr: string;
  ms: number;
  timedOut?: boolean;
}

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

/** A session's settings: an agent-tools role, or a list of built-in tools, plus the model, effort and time limit. */
export interface SessionSettings {
  role?: string;
  tools?: string[];
  model: string;
  effort: Effort;
  timeoutMin: number;
}

/** A session runs under an agent-tools role, or with only the listed built-in tools. */
export type SessionAccess = { role: string; tools?: undefined } | { tools: string[]; role?: undefined };

/** Everything a session needs to start. */
export type SessionSpec = SessionAccess & {
  kind: string;
  cwd: string;
  model: string;
  effort: Effort;
  timeoutMs: number;
  schema?: object;
  addDirs?: string[];
  env?: Record<string, string>;
  prompt: string;
  logFile: string;
};

/** The tokens a session used, from its result event. */
export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
}

/** What a finished session reports. `structured` is its answer, checked against the spec's schema. */
export interface SessionResult {
  exit: number | null;
  structured: unknown;
  costUsd: number | null;
  durationMs: number | null;
  turns: number | null;
  sessionId: string | null;
  subtype?: string | null;
  timedOut?: boolean;
  usage?: Usage | null;
}

/** A session's cost, time, tokens and log, as a run line keeps them. */
export interface SessionSummary {
  sessionId: string | null;
  costUsd: number | null;
  durationMs: number | null;
  turns: number | null;
  exit: number | null;
  timedOut?: true;
  usage?: Usage;
  /** the session's stream-json log */
  log?: string;
}

/** The world a harness runs in: programs, sessions, the clock and the log. Tests pass their own. */
export interface Io {
  run(program: string, args: string[], opts?: RunOptions): Promise<RunResult>;
  session(spec: SessionSpec): Promise<SessionResult>;
  now(): Date;
  log(line: string): void;
}

/** The worktree commands a repo may replace in worktrees.run. */
export type WorktreeCommand = "new" | "newDetached" | "rm";

/** Each worktree leases a block of `step` ports; the blocks start at `from`, and there are `blocks` of them. */
export interface PortsConfig {
  /** the variable the dev server and e2e read the port from */
  env?: string;
  from?: number;
  step?: number;
  blocks?: number;
}

/** The repo's own commands that a config names. */
export type CommandName = "install" | "build" | "typecheck" | "lint" | "test" | "testRelated" | "e2e";

/** A gate step: one of the repo's commands, or one of groundwork's checks. */
export type GateStep =
  | "rules"
  | "ratchet"
  | "testCost"
  | "typecheck"
  | "lint"
  | "test"
  | "testRelated"
  | "build"
  | "e2e"
  | "doors"
  | "redGreen"
  | "relatedTest"
  | "callers"
  | "specOwner"
  | "specWords"
  | "testsKept"
  | "testDb"
  | "testTime"
  | "sections";

/** A suite is one of the repo's commands whose runs write a JUnit report. */
export type SuiteName = Extract<CommandName, "test" | "e2e">;

/** The test architecture: suites and their budgets, the shared build, and the database pool. */
export interface TestsConfig {
  /** each suite's default soft line: a suite over it is recorded for the suite's optimizer, and passes */
  budgetSec?: number;
  /** each suite's default hard line: a suite over it fails */
  hardBudgetSec?: number;
  /** each suite's default timeout, counted from when the run holds the lock; 5 times the hard line, at least 30 min, by default */
  timeoutSec?: number;
  /** the most test time a change's own new and changed tests may add, in slot-seconds */
  changeBudgetSec?: number;
  /** the test optimizer: testPaths are files beyond the test globs that count as tests, such as a jest setup file */
  optimizer?: { testPaths?: string[] };
  /** heavy: the suite saturates the machine, so it runs holding the machine-wide "heavy" lock */
  /** files: the command that runs only the test files appended to it, for timing a change's own tests */
  /** timeoutSec: how long a run may take once it holds the lock before its whole process group is stopped */
  /** light: a run of a few of its files, and the gate's testRelated for the unit suite, take no heavy lock; full and --exclusive runs still do */
  suites?: Partial<Record<SuiteName, { junit: string; budgetSec?: number; hardBudgetSec?: number; heavy?: boolean; light?: boolean; files?: string[]; timeoutSec?: number }>>;
  /** unshared: entries of `out` each checkout keeps as its own rather than linking from the cache, ["cache"] by default */
  /**
   * build: envFiles are the env files the build reads, git-ignored ones included (Next.js's production set by default);
   * envVars are globs naming the process env values it bakes in (NEXT_PUBLIC_* by default). Both join the cache key.
   */
  build?: { command: string[]; out: string; inputs: string[]; env?: Record<string, string>; unshared?: string[]; envFiles?: string[]; envVars?: string[] };
  db?: {
    /** prints the lease as one JSON object; {pid} and {prepareKey} are filled in */
    acquire: string[];
    /** {identity} is filled in */
    release: string[];
    /** env name to a template of the lease's JSON fields, such as "{url}" */
    env: Record<string, string>;
    /** files whose content keys the prepared base, hashed into {prepareKey} */
    prepareInputs?: string[];
    /** run against a fresh lease, with its env; exits nonzero when the clone lacks what the code reads */
    verify?: string[];
    /** how acquire takes each lease option, appended when a lease asks for it, e.g. ttl: ["--ttl", "{ttl}"] */
    options?: Partial<Record<"ttl" | "tag" | "setup", string[]>>;
    /** run in the checkout before each lease that names no setup; prints the folder of setup SQL the clone needs, or nothing */
    setup?: string[];
  };
}

/** The parts of .groundwork/config.jsonc that groundwork reads (schemas/config.schema.json has all of it). */
export interface Config {
  commands?: Partial<Record<CommandName, string[]>>;
  /** pushEnv: env every harness push runs with, such as the variable that makes the repo's own pre-push hook stand down;
  /** ship: github (the default) opens PRs; local commits to a branch and merges it into the base, for a repo with no remote */
  git?: { pushEnv?: Record<string, string>; ship?: "github" | "local" };
  e2e?: { specDir?: string; projects?: string[] };
  worktrees?: {
    dir?: string;
    base?: string;
    mergeTargets?: string[];
    copy?: string[];
    sharedDeps?: boolean;
    /** the lock file, relative to the main checkout, held around git worktree add and remove */
    addLock?: string;
    /** false keeps the section's session-wide effects off: the Bash refusals and gc at session start */
    sessionHooks?: boolean;
    idleDays?: number;
    ports?: PortsConfig;
    run?: Partial<Record<WorktreeCommand, string[]>>;
  };
  gate?: {
    base?: string;
    steps?: GateStep[];
    preCommit?: GateStep[];
    prePush?: GateStep[];
    /** globs narrowing the changed files a per-file step (lint, testRelated) is given */
    files?: Partial<Record<GateStep, string[]>>;
    /** times the Stop hook blocks a session; 0 turns the hook off while check keeps its steps */
    hookBlocks?: number;
    /** the steps the Stop hook runs, when cheaper than gate.steps */
    hookSteps?: GateStep[];
    /**
     * the spec files the specOwner step reads, each owning the files its frontmatter `sources:` lists; exclude: files
     * no spec owns, in place of the defaults; unowned: more files no spec owns, beside exclude or the defaults;
     * minNewWords: how many words the specWords step asks an owning spec's edit to add (3 by default)
     */
    specOwner?: { specs?: string[]; exclude?: string[]; unowned?: string[]; minNewWords?: number };
    /**
     * database tests: the files `tests` names (**\/*.db.test.* by default) run through `command`, with the files
     * appended, against a clone tests.db leases, the clone's URL in GROUNDWORK_DB_URL; a run is stopped past
     * timeoutSec (300 by default)
     */
    testDb?: { command: string[]; tests?: string[]; timeoutSec?: number };
    /** a change tag, such as refactor, to the steps a change with that tag skips */
    exempt?: Record<string, GateStep[]>;
    /** globs naming the unit test files, and the argv that runs the test files appended to it */
    redGreen?: { tests?: string[]; command?: string[] };
    /** which changed files need a test, what counts as one, and which e2e specs cover each route */
    /** linked: the files code names by path, such as SQL, that the graph follows to the code loading them; every .sql file by default */
    relatedTest?: { sources?: string[]; tests?: string[]; depth?: number; routes?: Record<string, string[]>; linked?: string[] };
    /** which screens' specs the e2e step runs for a changed file: the nearest routes rendering it (the default), or all */
    e2eReach?: "nearest" | "all";
    /** how many callers of each export whose signature changed must be in tests that ran */
    callers?: { sample?: number };
    run?: string[];
    env?: Record<string, string>;
    timeoutMin?: number;
  };
  tests?: TestsConfig;
  /** the folder of journeys, relative to the checkout */
  app?: { journeys?: string };
  rules?: Record<string, never>;
  guard?: { protect?: (string | { path: string; editableBy: string[] })[] };
  sections?: { locked?: string[] };
  doors?: { helper?: string };
  observe?: { sources?: string[]; sinceDays?: number; repeatsBeforeConvert?: number };
  cleanup?: { base?: string; prBase?: string };
  /** concurrency: how many classes a tune round builds at once */
  tune?: { concurrency?: number };
  review?: ReviewConfig;
  questions?: { via: "todo" };
  sessions?: Record<string, Partial<SessionSettings>>;
  /** other tools' sections, such as consumers.devpipe, which groundwork keeps and never reads */
  consumers?: Record<string, unknown>;
}

/**
 * What happens to a harness's PR. merge: a reviewer session judges it, and an approved PR merges once its checks pass
 * while a rejected or unresolved one closes; advise: the reviewer judges it and a person merges; manual: a person
 * reviews it alone.
 */
export type ReviewMode = "merge" | "advise" | "manual";

/** How harness PRs are reviewed, by kind: "tune.<fix kind>", "cleanup", or the kind `groundwork review --kind` names. */
export interface ReviewConfig {
  /** a kind, or the harness part of one, to its mode; the most specific key wins */
  modes?: Record<string, ReviewMode>;
  /** fix rounds a "changes" verdict gets before the PR is left unresolved */
  fixRounds?: number;
  /** how long a merge waits for the PR's checks */
  checksTimeoutMin?: number;
}

/** One thing a reviewer found, with evidence a person can check and the change that would settle it. */
export interface ReviewFinding {
  claim: string;
  evidence: { kind: "command" | "file" | "behavior"; detail: string };
  fix: string;
}

/** The reviewer session's answer (jobs/shared/review.ts REVIEW_SCHEMA). */
export interface ReviewAnswer {
  verdict: "approve" | "changes" | "reject";
  summary: string;
  findings: ReviewFinding[];
  checked: string[];
}

/** A review's answer and cost, and its verdict once checked: changes or reject with no evidenced finding is invalid. */
export interface Review extends Asked<ReviewAnswer> {
  verdict: ReviewAnswer["verdict"] | "invalid";
}

/** A PR's merge: done, or refused with gh's message. */
export type Merged = { ok: true } | { ok: false; error: string };

export type EffectKind = "git" | "gh" | "worktree" | "runs" | "writes" | "appends";

/** A job file's `meta`: why it exists and what it changes, as `kind:target`; a session job adds its brief and settings. */
export interface JobMeta {
  id: string;
  why: string;
  effects: `${EffectKind}:${string}`[];
  brief?: string;
  session?: SessionSettings;
}

/** The fields of an item's line in runs.jsonl that rh.inWorktree sets; each harness's line type adds its own. */
export interface RunLine {
  ts?: string;
  round?: string;
  branch?: string;
  worktree?: string;
  outcome?: string;
  error?: string;
  finished?: string;
  cleanupError?: string;
  pr?: string;
}

/** A round's folder and the harness's runs.jsonl. */
export interface Records {
  dir: string;
  file(name: string): string;
  write(name: string, data: unknown): void;
  sessionLog(name: string): string;
  append(line: RunLine): void;
  /** Every line the harness has written, in every round; `L` is the harness's own line type. */
  runs<L extends RunLine = RunLine>(): L[];
}

/** What `accept` says about a session's answer: the value to keep, or why it is rejected. */
export type Verdict<T> = { value: T; errors?: undefined } | { errors: string[]; value?: undefined };

export interface AskSpec<T> {
  cwd: string;
  schema: object;
  prompt?: string;
  log?: string;
  /** When set, the session runs with the gate's environment for this base. */
  base?: string;
  /** folders the session may read and edit beside its cwd and the round folder */
  addDirs?: string[];
  /** checks the answer; it may await a program, which then runs under the harness's io like any other */
  accept?: (answer: unknown) => Verdict<T> | Promise<Verdict<T>>;
}

/** A session's answer, null when it gave none, the session that gave it, and every session the ask ran. */
export interface Asked<T> {
  answer: T | null;
  session: SessionSummary;
  /** each session in order, a rejected one included, with its log; the last is `session` */
  attempts: SessionSummary[];
}

/** A session's answer and cost from a worktree, and whether the worktree changed. */
export interface Changed<T> extends Asked<T> {
  changed: boolean;
}

/** The gate's result in a worktree. */
export interface GateResult {
  pass: boolean;
  ms: number;
  tail: string;
}

/** A PR's subject, the bullets of its commit body, and its description. */
export interface Change {
  subject: string;
  bullets: string[];
  body: string;
}

/** How an item ended; `keep` keeps its worktree to look at. */
export interface Ended {
  outcome: string;
  keep?: boolean;
  error?: string;
}

/** One item's worktree. */
export interface Wt {
  branch: string;
  path: string;
}

/** The repo's worktrees; `create` and `createDetached` return the new worktree's path. */
export interface Worktrees {
  at(name: string): string;
  create(name: string): Promise<string>;
  createDetached(name: string): Promise<string>;
  remove(name: string): Promise<void>;
  /** `stem`, or stem-2, stem-3 ...: the first name with no worktree, local branch or remote branch yet. */
  freshName(stem: string): Promise<string>;
}

/** What every job and step in a round shares. */
export interface Rh {
  io: Io;
  cfg: Config;
  rec: Records;
  repo: string;
  round: string;
  base: string;
  keep: boolean;
  /** folders searched for a session's brief before groundwork's own */
  briefs: string[];
  worktrees: Worktrees;
  log(msg: string): void;
  /** The round's saved cache.json over `empty`, or `empty` when the round has none. */
  loadCache<C extends object>(empty: C): C;
  saveCache(cache: object): void;
  inWorktree<L extends RunLine>(stem: string, log: L, fn: (wt: Wt) => Promise<Ended>): Promise<L>;
  /** Like inWorktree, in the worktree called `name`, made when missing and never removed, so later rounds resume in it. */
  inNamedWorktree<L extends RunLine>(name: string, log: L, fn: (wt: Wt) => Promise<Ended>): Promise<L>;
  session<T>(meta: JobMeta, spec: AskSpec<T> & { accept: (answer: unknown) => Verdict<T> | Promise<Verdict<T>> }): Promise<Asked<T> & { answer: T }>;
  session<T>(meta: JobMeta, spec: AskSpec<T>): Promise<Asked<T>>;
}

/** The command-line options every harness takes; `only` is its own list flag, --classes or --items. */
export interface HarnessOptions {
  repo: string;
  round?: string;
  out?: string;
  base?: string;
  keep?: boolean;
  help?: boolean;
  only?: string[];
  /** the harness's own flags, by name without the dashes */
  flags?: Record<string, string | boolean | undefined>;
  /** the arguments that are not flags, such as the suite a harness works on */
  args?: string[];
}

/** One of a harness's own flags: its type and what it does, for the help. */
export interface HarnessFlag {
  type: "string" | "boolean";
  does: string;
}

/** What a harness's round takes beyond `rh`: the branch its PRs go into, and the ids to run. */
export interface RoundParams {
  prBase: string;
  only: string[];
}

/** A runner harness: how it reads its config and params, and the function that runs a round. */
export interface Harness<P extends RoundParams = RoundParams> {
  name: string;
  /** the command that runs it, when not `groundwork <name>` */
  command?: string;
  usage: string;
  list: { flag: string; does: string };
  /** its own flags beyond the shared ones, by name without the dashes */
  flags?: Record<string, HarnessFlag>;
  /** what its arguments that are not flags are, e.g. "<suite>"; none when unset */
  args?: string;
  /** a folder of the harness's own briefs, searched before groundwork's */
  briefs?: string;
  /** background work, such as groundwork's own improvement loops: every exclusive take of a lock beneath it is polite */
  background?: boolean;
  prepare(opts: HarnessOptions, io: Io): Promise<P & { cfg: Config; base: string }>;
  /** Runs the round and returns the latest line of every item. */
  run(rh: Rh, params: P): Promise<RunLine[]>;
  /** The process's exit code from the round's lines; 1 when an item errored and 0 otherwise when unset. */
  exitCode?(lines: RunLine[]): number;
}

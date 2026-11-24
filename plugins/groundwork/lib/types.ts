// The types every runner harness and job shares: the world it runs in (io), the config, the round's records and rh.

export interface RunOptions {
  cwd?: string;
  env?: Record<string, string>;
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

/** Everything a session needs to start. */
export interface SessionSpec {
  kind: string;
  cwd: string;
  role?: string;
  tools?: string[];
  model: string;
  effort: Effort;
  timeoutMs: number;
  schema?: object;
  addDirs?: string[];
  env?: Record<string, string>;
  prompt: string;
  logFile: string;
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
}

/** A session's cost and time, as a run line keeps them. */
export interface SessionSummary {
  sessionId: string | null;
  costUsd: number | null;
  durationMs: number | null;
  turns: number | null;
  exit: number | null;
  timedOut?: true;
}

/** The world a harness runs in: programs, sessions, the clock and the log. Tests pass their own. */
export interface Io {
  run(program: string, args: string[], opts?: RunOptions): Promise<RunResult>;
  session(spec: SessionSpec): Promise<SessionResult>;
  now(): Date;
  log(line: string): void;
}

/** The parts of .groundwork/config.jsonc the harnesses read (schemas/config.schema.json has all of it). */
export interface Config {
  worktrees?: {
    dir?: string;
    base?: string;
    run?: Partial<Record<"new" | "newDetached" | "rm", string[]>>;
  };
  gate?: { base?: string; run?: string[]; env?: Record<string, string>; timeoutMin?: number };
  observe?: { sinceDays?: number; repeatsBeforeConvert?: number };
  cleanup?: { base?: string; prBase?: string };
  sessions?: Record<string, Partial<SessionSettings>>;
}

export type EffectKind = "git" | "gh" | "worktree" | "runs" | "writes" | "appends";

/** A job file's `meta`: why it exists and what it changes, as `kind:target`; a session job adds its brief and settings. */
export interface JobMeta {
  id: string;
  why: string;
  effects: `${EffectKind}:${string}`[];
  brief?: string;
  session?: SessionSettings;
}

/** One item's line in runs.jsonl: the harness's fields, what it recorded, and how the item ended. */
export interface RunLine {
  ts: string;
  round: string;
  branch?: string;
  worktree?: string;
  outcome?: string;
  error?: string;
  finished?: string;
  cleanupError?: string;
  [recorded: string]: unknown;
}

/** A round's folder and the harness's runs.jsonl. */
export interface Records {
  root: string;
  dir: string;
  file(name: string): string;
  write(name: string, data: unknown): void;
  sessionLog(name: string): string;
  append(line: RunLine): void;
  runs(): RunLine[];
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
  accept?: (answer: unknown) => Verdict<T>;
}

/** A session's answer, null when it gave none, and its cost and time. */
export interface Asked<T> {
  answer: T | null;
  session: SessionSummary;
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

export interface Ended {
  outcome: string;
  keep: boolean;
  error?: string;
}

/** One item's worktree, and its line in runs.jsonl. */
export interface Wt {
  branch: string;
  path: string;
  line: RunLine;
  /** Puts `value` on the item's line as `name`, and returns it. */
  record<T>(name: string, value: T): T;
  /** Ends the item with `outcome`; `keep` keeps the worktree to look at. */
  end(outcome: string, opts?: { keep?: boolean; error?: string }): Ended;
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
  values: Record<string, unknown>;
  lines: RunLine[];
  log(msg: string): void;
  writeSummary(): void;
  step<T>(name: string, fn: () => T | Promise<T>): Promise<T>;
  inWorktree(stem: string, fields: Record<string, unknown>, fn: (wt: Wt) => Promise<Ended>): Promise<RunLine>;
  session<T>(meta: JobMeta, spec: AskSpec<T> & { accept: (answer: unknown) => Verdict<T> }): Promise<Asked<T> & { answer: T }>;
  session<T>(meta: JobMeta, spec: AskSpec<T>): Promise<Asked<T>>;
}

/** The command-line options every harness takes, plus its own list as `classes` or `items`. */
export interface HarnessOptions {
  repo: string;
  round?: string;
  out?: string;
  base?: string;
  from?: string;
  until?: string;
  keep?: boolean;
  help?: boolean;
  classes?: string[];
  items?: string[];
}

/** A runner harness: how it reads its config and params, its summary, and the function that runs a round. */
export interface Harness<P extends { base: string }> {
  name: string;
  usage: string;
  list: { flag: string; does: string };
  prepare(opts: HarnessOptions, io: Io): Promise<P & { cfg: Config }>;
  summary?(values: Record<string, unknown>, rh: Rh): string;
  run(rh: Rh, params: P & { repo: string; round: string }): Promise<unknown>;
}

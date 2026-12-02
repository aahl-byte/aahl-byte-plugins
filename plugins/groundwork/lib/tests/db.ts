// Leases a database clone from the repo's pool and maps it into the env names the repo reads.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fill, tail } from "../rh.ts";
import { fingerprint } from "./build.ts";
import { timed } from "./timeline.ts";
import type { TestsConfig } from "../types.ts";

export type DbConfig = NonNullable<TestsConfig["db"]>;

/** A leased clone: its identity, the repo's env names filled from it, and what the pool said about it. */
export interface Lease {
  identity: string;
  env: Record<string, string>;
  /** the clone's connection URL, when the pool gives one */
  url?: string;
  /** when the pool takes the clone back, when the pool says */
  expiresAt?: string;
  /** every field of the pool's lease, as strings */
  fields: Record<string, string>;
}

/** What a lease may ask the pool for beyond a default clone; each is passed through tests.db.options. */
export interface LeaseOptions {
  /** minutes until the pool takes the clone back */
  ttl?: number;
  /** the clone's base, such as a fixtures layer */
  tag?: string;
  /** a folder of setup SQL applied to the clone's base */
  setup?: string;
}

/**
 * Acquires one clone, owned by `ownerPid` so the pool reclaims it when that process exits. A lease that names no
 * setup gets the folder tests.db.setup prints for the checkout, so every clone carries the branch's schema.
 */
export function lease(checkout: string, db: DbConfig, ownerPid: number, options: LeaseOptions = {}): Lease {
  const setup = options.setup ?? checkoutSetup(checkout, db);
  return timed("lease db", "db", () => acquire(checkout, db, ownerPid, { ...options, ...(setup ? { setup } : {}) }));
}

/** The setup folder tests.db.setup prints for this checkout, absolute; undefined when there is no command or it prints nothing. */
function checkoutSetup(checkout: string, db: DbConfig): string | undefined {
  if (!db.setup) return undefined;
  const r = spawnSync(db.setup[0], db.setup.slice(1), { cwd: checkout, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`tests.db.setup (${db.setup.join(" ")}) exited ${r.status ?? r.error?.message}: ${tail(r.stderr || r.stdout, 10)}`);
  const dir = r.stdout.trim().split("\n").pop()?.trim();
  return dir ? path.resolve(checkout, dir) : undefined;
}

/** The acquire command with each requested option's arguments; an option the config can't pass is an error. */
function acquireArgv(checkout: string, db: DbConfig, ownerPid: number, options: LeaseOptions): string[] {
  const prepareKey = fingerprint(checkout, db.prepareInputs ?? []);
  const extra: string[] = [];
  for (const [name, value] of Object.entries(options) as [keyof LeaseOptions, string | number | undefined][]) {
    if (value === undefined) continue;
    const template = db.options?.[name];
    if (!template) throw new Error(`a lease asked for ${name}, but tests.db.options.${name} doesn't say how the pool takes it`);
    extra.push(...fill(template, { [name]: String(value) }));
  }
  return [...fill(db.acquire, { pid: String(ownerPid), prepareKey }), ...extra];
}

function acquire(checkout: string, db: DbConfig, ownerPid: number, options: LeaseOptions): Lease {
  const argv = acquireArgv(checkout, db, ownerPid, options);
  const r = spawnSync(argv[0], argv.slice(1), { cwd: checkout, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  if (r.status !== 0) throw new Error(`${argv.join(" ")} exited ${r.status}; see its message above`);
  let fields: Record<string, unknown>;
  try {
    fields = JSON.parse(r.stdout) as Record<string, unknown>;
  } catch {
    throw new Error(`${argv[0]} printed no JSON lease; tests.db.acquire must print one JSON object`);
  }
  const vars = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, String(v)]));
  if (!vars.identity) throw new Error(`${argv[0]}'s lease has no identity, so it could not be released`);
  const env = Object.fromEntries(Object.entries(db.env).map(([name, template]) => [name, fill([template], vars)[0]]));
  return { identity: vars.identity, env, ...(vars.url ? { url: vars.url } : {}), ...(vars.expiresAt ? { expiresAt: vars.expiresAt } : {}), fields: vars };
}

/** Releases a clone; releasing one already gone is not an error. */
export function release(checkout: string, db: DbConfig, identity: string): number {
  const argv = fill(db.release, { identity });
  return timed("release db", "db", () => spawnSync(argv[0], argv.slice(1), { cwd: checkout, stdio: ["ignore", "ignore", "inherit"] }).status ?? 1);
}

/** Leases a clone, runs `db.verify` against it, and releases it however that went. */
export function verifyLease(checkout: string, db: DbConfig): { ok: true } | { ok: false; why: string } {
  let l: Lease;
  try {
    l = lease(checkout, db, process.pid);
  } catch (e) {
    return { ok: false, why: `leasing a clone failed: ${(e as Error).message}` };
  }
  try {
    if (!db.verify) return { ok: true };
    const r = spawnSync(db.verify[0], db.verify.slice(1), { cwd: checkout, encoding: "utf8", env: { ...process.env, ...l.env } });
    if (r.status === 0) return { ok: true };
    return { ok: false, why: `${db.verify.join(" ")} failed on a fresh clone: ${tail(`${r.stdout}\n${r.stderr}`, 3).replace(/\n/g, " ")}` };
  } finally {
    release(checkout, db, l.identity);
  }
}

/** The lease as dotenv lines, with the identity a release needs. */
export const dotenv = (l: Lease): string =>
  [...Object.entries(l.env).map(([k, v]) => `${k}=${JSON.stringify(v)}`), `GROUNDWORK_DB_IDENTITY=${JSON.stringify(l.identity)}`].join("\n");

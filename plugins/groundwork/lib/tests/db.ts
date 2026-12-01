// Leases a database clone from the repo's pool and maps it into the env names the repo reads.
import { spawnSync } from "node:child_process";
import { fill, tail } from "../rh.ts";
import { fingerprint } from "./build.ts";
import { timed } from "./timeline.ts";
import type { TestsConfig } from "../types.ts";

export type DbConfig = NonNullable<TestsConfig["db"]>;

export interface Lease {
  identity: string;
  env: Record<string, string>;
}

/** Acquires one clone, owned by `ownerPid` so the pool reclaims it when that process exits. */
export function lease(checkout: string, db: DbConfig, ownerPid: number): Lease {
  return timed("lease db", "db", () => acquire(checkout, db, ownerPid));
}

function acquire(checkout: string, db: DbConfig, ownerPid: number): Lease {
  const prepareKey = fingerprint(checkout, db.prepareInputs ?? []);
  const argv = fill(db.acquire, { pid: String(ownerPid), prepareKey });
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
  return { identity: vars.identity, env };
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

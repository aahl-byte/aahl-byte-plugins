// Leases a database clone from the repo's pool and maps it into the env names the repo reads.
import { spawnSync } from "node:child_process";
import { fill } from "../rh.ts";
import { fingerprint } from "./build.ts";
import type { TestsConfig } from "../types.ts";

export type DbConfig = NonNullable<TestsConfig["db"]>;

export interface Lease {
  identity: string;
  env: Record<string, string>;
}

/** Acquires one clone, owned by `ownerPid` so the pool reclaims it when that process exits. */
export function lease(checkout: string, db: DbConfig, ownerPid: number): Lease {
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
  return spawnSync(argv[0], argv.slice(1), { cwd: checkout, stdio: "inherit" }).status ?? 1;
}

/** The lease as dotenv lines, with the identity a release needs. */
export const dotenv = (l: Lease): string =>
  [...Object.entries(l.env).map(([k, v]) => `${k}=${JSON.stringify(v)}`), `GROUNDWORK_DB_IDENTITY=${JSON.stringify(l.identity)}`].join("\n");

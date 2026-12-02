// Results that passed, kept by a key naming exactly what they judged, so the same run on the same code returns at once.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const KEEP = 200;

/** Kept beside the ledger, in its own folder per kind of result. */
const dir = (ctx, kind) => path.join(path.dirname(ctx.ledger), "passed", kind);

/** The key for `parts`, hashed. */
export const passKey = (parts) => crypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 24);

/** What a run kept under `key`, or null. */
export function passedBefore(ctx, kind, key) {
  const file = path.join(dir(ctx, kind), `${key}.json`);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
}

/** Keeps `value` under `key`, and all but the newest keys go. */
export function keepPassed(ctx, kind, key, value) {
  const d = dir(ctx, kind);
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, `${key}.json`), JSON.stringify(value));
  const old = fs
    .readdirSync(d)
    .map((f) => ({ f, t: fs.statSync(path.join(d, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t)
    .slice(KEEP);
  for (const { f } of old) fs.rmSync(path.join(d, f), { force: true });
}

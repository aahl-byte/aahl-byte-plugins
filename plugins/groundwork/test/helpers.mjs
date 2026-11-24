import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const PLUGIN = path.resolve(import.meta.dirname, "..");

export function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "groundwork-test-"));
}

export const ok = (stdout = "") => ({ exit: 0, stdout, stderr: "", ms: 1 });
export const fail = (stdout = "", stderr = "") => ({ exit: 1, stdout, stderr, ms: 1 });

/** Reads a JSON-lines file into objects; an absent file reads as none. */
export function readLines(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
}

/** An `rh` for calling one job directly: a fake io, a config and a round folder in a temp repo. */
export async function fakeRh({ run = async () => ok(), session = () => ({ exit: 0, structured: null }), cfg = {}, rh: name = "test" } = {}) {
  const { askSession } = await import("../lib/harness/session.mjs");
  const { roundRecords } = await import("../lib/rh.mjs");
  const repo = tmpDir();
  const calls = [];
  const sessions = [];
  const io = {
    run: async (program, args, opts = {}) => (calls.push({ program, args, cwd: opts.cwd, env: opts.env }), run(program, args, opts)),
    session: async (s) => (sessions.push(s), session(s, sessions.length)),
    now: () => new Date("2026-11-28T12:00:00Z"),
    log: () => {},
  };
  const rh = { io, cfg, repo, round: "round-1", keep: false, rec: roundRecords(repo, name, "round-1"), log: () => {} };
  rh.session = (meta, spec) => askSession(rh, meta, spec);
  return { rh, repo, calls, sessions };
}

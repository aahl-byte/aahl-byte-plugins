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

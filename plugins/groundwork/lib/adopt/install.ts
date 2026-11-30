// Scaffolds the parts a repo's config turns on; each step keeps what is already there, so a rerun changes nothing.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Config } from "../types.ts";

/** The parts install can scaffold. */
export const INSTALL_PARTS = ["records", "rules", "doors"] as const;
export type InstallPart = (typeof INSTALL_PARTS)[number];

/** What one step did to one path; `skipped` says why nothing was written. */
export type Step = { path: string; did: "wrote" | "kept" | "appended" } | { path: string; did: "skipped"; why: string };

/** The records groundwork keeps locally, which git ignores. */
export const IGNORED_RECORDS = [".groundwork/observations/", ".groundwork/rounds/"];

/** The parts the config turns on, in install order. Records are on for every adopted repo. */
export function partsOn(cfg: Config): InstallPart[] {
  return INSTALL_PARTS.filter((part) => part === "records" || cfg[part] !== undefined);
}

/** Adds each ignored record folder that .gitignore does not list yet. */
export function installRecords(repo: string): Step[] {
  const file = path.join(repo, ".gitignore");
  const lines = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n") : [];
  const missing = IGNORED_RECORDS.filter((entry) => !lines.includes(entry));
  if (!missing.length) return [{ path: ".gitignore", did: "kept" }];
  const text = lines.join("\n");
  const sep = text === "" || text.endsWith("\n\n") ? "" : text.endsWith("\n") ? "\n" : "\n\n";
  fs.writeFileSync(file, `${text}${sep}# groundwork's local records\n${missing.join("\n")}\n`);
  return [{ path: ".gitignore", did: "appended" }];
}

/** Makes the rules folder and the baselines folder, each kept in git by a .gitkeep. */
export function installRules(repo: string, cfg: Config): Step[] {
  const dirs = [cfg.rules?.dir ?? ".groundwork/rules", cfg.rules?.baselines ?? ".groundwork/baselines"];
  return dirs.map((dir) => {
    const keep = path.join(dir, ".gitkeep");
    if (fs.existsSync(path.join(repo, dir))) return { path: dir, did: "kept" };
    fs.mkdirSync(path.join(repo, dir), { recursive: true });
    fs.writeFileSync(path.join(repo, keep), "");
    return { path: keep, did: "wrote" };
  });
}

/** Runs `groundwork doors install`, which keeps every door file that exists. Returns its exit code. */
export function installDoors(repo: string, cfg: Config): number {
  const script = path.resolve(import.meta.dirname, "..", "doors", "install.mjs");
  const helper = cfg.doors?.helper ? ["--helper", cfg.doors.helper] : [];
  return spawnSync(process.execPath, [script, "--repo", repo, ...helper], { stdio: "inherit" }).status ?? 1;
}

/** The pre-push hook install leaves out while `groundwork check` is not built, when the config asks for one. */
export function prePushSkipped(cfg: Config): Step[] {
  if (!cfg.gate?.prePush?.length) return [];
  return [{ path: "pre-push hook", did: "skipped", why: "groundwork check is not built yet, so there is no whole-repo gate to run" }];
}

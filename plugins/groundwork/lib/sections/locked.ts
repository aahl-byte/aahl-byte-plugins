import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { blobs } from "../diff.ts";
import type { Config } from "../types.ts";
import { sectionsOf, type Section } from "./parse.ts";

export const DEFAULT_LOCKED = [
  "**/*.feature",
  "**/INTENT.md",
  "**/INTENT_*.md",
  "**/{CLAUDE,CLAUDE.local,AGENTS}.md",
  "**/SKILL.md",
  "**/.claude/{skills,commands,agents,rules,workflows}/**/*.md",
  "**/.agents/skills/**/*.md",
];

export type Tree = { commit: string } | "index" | "working tree";

export function lockedSections(checkout: string, cfg: Config, tree: Tree): Section[] {
  const globs = cfg.sections?.locked ?? DEFAULT_LOCKED;
  const isLocked = (file: string) => globs.some((glob) => matchesWithDotFolders(file, glob));
  const files = tree === "working tree" ? workingFiles(checkout, isLocked) : gitFiles(checkout, tree, isLocked);
  return files.flatMap(({ file, text }) => sectionsOf(file, text));
}

function matchesWithDotFolders(file: string, glob: string): boolean {
  const plain = (s: string) => s.replace(/(^|[/{,])\./g, "$1\u0001");
  return path.matchesGlob(plain(file), plain(glob));
}

interface LockedFile {
  file: string;
  text: string;
}

const linkText = (target: string): string => `This file is a link to ${target}`;
const isLinkMode = (mode: string): boolean => mode === "120000";

const listed = (checkout: string, args: string[]): string[] =>
  execFileSync("git", args, { cwd: checkout, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 })
    .split("\0")
    .filter(Boolean);

function gitFiles(checkout: string, tree: { commit: string } | "index", isLocked: (file: string) => boolean): LockedFile[] {
  const entries = tree === "index" ? listed(checkout, ["ls-files", "--stage", "-z"]) : listed(checkout, ["ls-tree", "-r", "-z", tree.commit]);
  const locked = entries
    .map((entry) => ({ file: entry.slice(entry.indexOf("\t") + 1), mode: entry.slice(0, 6), blob: /\b[0-9a-f]{40,64}\b/.exec(entry)![0] }))
    .filter(({ file, mode }) => isLocked(file) && mode !== "160000");
  const texts = blobs(checkout, locked.map((entry) => entry.blob));
  return locked.map(({ file, mode }, i) => ({ file, text: isLinkMode(mode) ? linkText(texts[i]!) : texts[i]! }));
}

function workingFiles(checkout: string, isLocked: (file: string) => boolean): LockedFile[] {
  const files = new Set(listed(checkout, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"]).filter(isLocked));
  return [...files].flatMap((file) => {
    const absolute = path.join(checkout, file);
    const stat = fs.lstatSync(absolute, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) return [{ file, text: linkText(fs.readlinkSync(absolute)) }];
    return stat?.isFile() ? [{ file, text: fs.readFileSync(absolute, "utf8") }] : [];
  });
}

// What a change holds against its base: the files it touches and the lines it adds.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { git } from "./checkout.ts";

/** A line added by the change: its file, its 1-based line number in the working tree, and its text. */
export interface AddedLine {
  file: string;
  line: number;
  text: string;
}

/** The files a change adds or modifies and the lines it adds, measured from `base`. */
export interface Change {
  base: string;
  files: string[];
  added: AddedLine[];
}

/** Where a change is measured from: the merge base of HEAD and `ref`, or `ref` itself when there is none. */
export function changeBase(checkout: string, ref: string): string {
  return git(checkout, ["merge-base", "HEAD", ref]) ?? ref;
}

/**
 * The working tree's change over `base`, new untracked files included; `files` narrows it.
 * `staged` reads only what is staged for the next commit, against HEAD.
 */
export function readChange(checkout: string, base: string, { files, staged }: { files?: string[]; staged?: boolean } = {}): Change {
  const scope = files?.length ? ["--", ...files] : [];
  const against = staged ? ["--cached"] : [base];
  const names = git(checkout, ["diff", "--name-only", "--diff-filter=ACMR", "--no-renames", ...against, ...scope]) ?? "";
  const diff = git(checkout, ["diff", "--unified=0", "--no-color", "--no-ext-diff", "--diff-filter=ACMR", ...against, ...scope]) ?? "";
  const changed = names.split("\n").filter(Boolean);
  const added = parseAddedLines(diff);
  if (!staged) {
    for (const file of untrackedFiles(checkout, files)) {
      changed.push(file);
      added.push(...linesOf(checkout, file));
    }
  }
  return { base: staged ? "HEAD" : base, files: [...new Set(changed)], added };
}

/** Lines the working tree adds over `base`, in tracked files and new untracked ones; `files` narrows them. */
export function addedLines(checkout: string, base: string, files?: string[]): AddedLine[] {
  return readChange(checkout, base, { files }).added;
}

/** groundwork's build cache in the repo's tree, which holds copies of the repo's code and is never part of it. */
const BUILD_CACHE_DIR = ".groundwork/cache/";

/** Every file in the checkout that git tracks or would track, the build cache left out even where .gitignore misses it. */
export function repoFiles(checkout: string): string[] {
  const tracked = (git(checkout, ["ls-files"]) ?? "").split("\n");
  return [...new Set([...tracked, ...untrackedFiles(checkout)])].filter((f) => f && !f.startsWith(BUILD_CACHE_DIR) && fs.existsSync(path.join(checkout, f)));
}

/** Every line of a file in the checkout, as added lines. */
export function linesOf(checkout: string, file: string): AddedLine[] {
  const text = fs.readFileSync(path.join(checkout, file), "utf8");
  return text.split("\n").map((t, i) => ({ file, line: i + 1, text: t }));
}

function untrackedFiles(checkout: string, files?: string[]): string[] {
  const scope = files?.length ? ["--", ...files] : [];
  return (git(checkout, ["ls-files", "--others", "--exclude-standard", ...scope]) ?? "").split("\n").filter(Boolean);
}

/** The added lines of a unified diff, numbered as in the new file. */
export function parseAddedLines(diff: string): AddedLine[] {
  const out: AddedLine[] = [];
  let file: string | null = null;
  let next = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) file = line === "+++ /dev/null" ? null : line.slice(6);
    else if (line.startsWith("@@")) next = Number(/\+(\d+)/.exec(line)?.[1] ?? 0);
    else if (line.startsWith("+") && file) out.push({ file, line: next++, text: line.slice(1) });
    else if (line.startsWith(" ")) next++;
  }
  return out;
}

/** Each object's text, such as `main:lib/db.ts`, read in one git process; null for one git doesn't have. */
export function blobs(checkout: string, objects: string[]): (string | null)[] {
  if (!objects.length) return [];
  const out = execFileSync("git", ["cat-file", "--batch"], { cwd: checkout, input: objects.join("\n") + "\n", maxBuffer: 256 * 1024 * 1024 });
  const texts: (string | null)[] = [];
  let at = 0;
  for (let i = 0; i < objects.length; i++) {
    const headerEnd = out.indexOf(10, at);
    const header = out.toString("utf8", at, headerEnd).split(" ");
    at = headerEnd + 1;
    if (header[1] !== "blob") {
      texts.push(null);
      continue;
    }
    const size = Number(header[2]);
    texts.push(out.toString("utf8", at, at + size));
    at += size + 1;
  }
  return texts;
}

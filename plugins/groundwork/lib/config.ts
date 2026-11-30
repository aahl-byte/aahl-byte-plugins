// Reads a repo's groundwork config, .groundwork/config.jsonc: JSON with comments and trailing commas.
import fs from "node:fs";
import path from "node:path";
import type { Config, Io } from "./types.ts";

export const CONFIG_FILE = ".groundwork/config.jsonc";

/** What to write in place of the text at a position, and the index to read next. */
type Rewrite = [emit: string, next: number];

/** Copies `text` with JSON strings kept as they are, and every other position rewritten by `step`. */
function rewriteOutsideStrings(text: string, step: (i: number) => Rewrite): string {
  let out = "";
  for (let i = 0; i < text.length; ) {
    if (text[i] === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    const [emit, next] = step(i);
    out += emit;
    i = next;
  }
  return out;
}

/** Parses JSONC: `//` and block comments are dropped, and so is a comma before a closing bracket. */
export function parseJsonc(text: string): unknown {
  const bare = rewriteOutsideStrings(text, (i) => {
    if (text.startsWith("//", i)) {
      const end = text.indexOf("\n", i);
      return ["", end === -1 ? text.length : end];
    }
    if (text.startsWith("/*", i)) {
      const end = text.indexOf("*/", i + 2);
      return [" ", end === -1 ? text.length : end + 2];
    }
    return [text[i], i + 1];
  });
  const noTrailing = rewriteOutsideStrings(bare, (i) => {
    if (bare[i] === ",") {
      const rest = bare.slice(i + 1).trimStart();
      if (rest.startsWith("}") || rest.startsWith("]")) return ["", i + 1];
    }
    return [bare[i], i + 1];
  });
  return JSON.parse(noTrailing);
}

/** The config in a checkout's working tree. */
export function readConfig(repo: string): Config {
  const file = path.join(repo, CONFIG_FILE);
  if (!fs.existsSync(file)) throw new Error(`${file} is missing; run /groundwork:adopt`);
  return parseJsonc(fs.readFileSync(file, "utf8")) as Config;
}

/** The config as committed at `ref`, so a round runs on the settings its base was merged with. */
export async function readConfigAt(io: Io, repo: string, ref: string): Promise<Config> {
  const r = await io.run("git", ["show", `${ref}:${CONFIG_FILE}`], { cwd: repo });
  if (r.exit !== 0) throw new Error(`${CONFIG_FILE} is not committed at ${ref}; commit it there first`);
  return parseJsonc(r.stdout) as Config;
}

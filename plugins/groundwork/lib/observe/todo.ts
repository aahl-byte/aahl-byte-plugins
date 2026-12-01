// Reads QA rejections and review notes out of a repo's .TODO store, as the todo CLI writes it.
import fs from "node:fs";
import path from "node:path";
import type { Observation } from "../tune/types.ts";

const FOLDERS = ["OPEN", "DEFERRED", "CANCELLED", "ARCHIVED"];
const ENTRY_FILE = /^(?<ts>.+)-(?<id>\d+)\.(?:md|yaml)$/;
const TRAILER = /\n?<!--todo\n(?<yaml>(?:.*\n)*?)-->\s*$/;
const FRONT = /^---\n(?<yaml>(?:.*\n)*?)---\n/;

/** One note or history file: its per-item id, its time, its metadata and, for a note, its Markdown. */
interface Entry {
  id: number;
  at: string;
  meta: Record<string, string>;
  body: string;
}

/** Every QA rejection, and every comment a person wrote while the item was in review, across all items. */
export function todoMisses(store: string): Observation[] {
  const misses: Observation[] = [];
  for (const item of itemDirs(store)) {
    const todo = path.basename(item);
    const history = readEntries(path.join(item, "history"));
    for (const note of readEntries(path.join(item, "notes"))) {
      if (note.meta.kind === "qa-rejection") misses.push(miss(todo, note, "qa-rejection", "QA rejected"));
      else if (note.meta.kind === "comment" && note.meta.via === "human" && statusAt(history, note.at) === "review") {
        misses.push(miss(todo, note, "review", "review note"));
      }
    }
  }
  return misses;
}

function miss(todo: string, note: Entry, kind: string, label: string): Observation {
  return { at: note.at, source: "todo", key: `todo:${todo}:${kind}:${note.id}`, what: `${label}: ${oneLine(note.body)}`, fix: null, ref: { todo } };
}

function itemDirs(store: string): string[] {
  return FOLDERS.flatMap((folder) => {
    const dir = path.join(store, folder);
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => path.join(dir, d.name));
  });
}

/** The status the item moved to last at or before `at`; class and tag changes in history are skipped. */
function statusAt(history: Entry[], at: string): string | null {
  let status: string | null = null;
  for (const h of history) if (!h.meta.field && h.at <= at && h.meta.to) status = h.meta.to;
  return status;
}

/** `{ts}-{id}.md` or `.yaml` entries in a directory, ordered by id; an absent directory has none. */
function readEntries(dir: string): Entry[] {
  if (!fs.existsSync(dir)) return [];
  const entries: Entry[] = [];
  for (const name of fs.readdirSync(dir)) {
    const m = ENTRY_FILE.exec(name);
    if (!m?.groups) continue;
    const text = fs.readFileSync(path.join(dir, name), "utf8");
    const { meta, body } = name.endsWith(".yaml") ? { meta: topLevelScalars(text), body: "" } : splitNote(text);
    entries.push({ id: Number(m.groups.id), at: fileTime(m.groups.ts), meta, body });
  }
  return entries.sort((a, b) => a.id - b.id);
}

/** A file name's `2026-11-16T17-50-48.157Z` back to `2026-11-16T17:50:48.157Z`. */
function fileTime(ts: string): string {
  return ts.replace(/^(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-/, "$1:$2:");
}

/** A note's metadata block, which ends the file in `<!--todo ... -->` or opens older files as `---` front matter. */
function splitNote(text: string): { meta: Record<string, string>; body: string } {
  const trailer = TRAILER.exec(text);
  if (trailer?.groups) return { meta: topLevelScalars(trailer.groups.yaml), body: text.slice(0, trailer.index) };
  const front = FRONT.exec(text);
  if (front?.groups) return { meta: topLevelScalars(front.groups.yaml), body: text.slice(front[0].length) };
  return { meta: {}, body: text };
}

/** The `key: value` lines at the top level of a YAML map, unquoted; nested values are left out. */
function topLevelScalars(yaml: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of yaml.split("\n")) {
    const m = /^([\w-]+):[ \t]*(.*?)[ \t]*$/.exec(line);
    if (!m || m[2] === "" || m[2] === "null") continue;
    const value = m[2];
    if (value.startsWith("'") && value.endsWith("'")) out[m[1]] = value.slice(1, -1).replace(/''/g, "'");
    else if (value.startsWith('"') && value.endsWith('"')) out[m[1]] = doubleQuoted(value);
    else out[m[1]] = value;
  }
  return out;
}

/** A double-quoted YAML scalar; an escape JSON lacks leaves the text between the quotes as written. */
function doubleQuoted(value: string): string {
  try {
    return JSON.parse(value) as string;
  } catch {
    return value.slice(1, -1);
  }
}

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

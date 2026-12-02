// Splits todo's notes and logs output into entries: a note opens on "[<id>]" at the line's start and a log entry on
// "  [<id>]"; each runs until the next.

export const NOTE = /^\[(\d+)\]/;
export const LOG_ENTRY = /^ {2}\[(\d+)\]/;

/** The output's entries, each with its id and its lines. */
export function entries(lines, opens) {
  const out = [];
  for (const line of lines) {
    const m = opens.exec(line);
    if (m) out.push({ id: Number(m[1]), lines: [line] });
    else if (out.length) out.at(-1).lines.push(line);
  }
  return out;
}

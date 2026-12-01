// A build's output cut to what an agent acts on: each error line with the few lines that follow it.
import { commandReport, lines } from "./shape.mjs";

// npm's "> script" banner and log lines; a "> 12 |" code-frame marker stays.
const NOISE = /^(> (?!\d+ \|)|npm (ERR!|error|warn) |\s*$)/;
const ERROR = /\b(error|ERROR|Error|failed|Failed)\b|[\u2716\u2717]/;
const CONTEXT = 6;

/** Runs of output, each starting at an error line and running CONTEXT lines past the last error in it. */
function errorBlocks(output) {
  const blocks = [];
  let block;
  let keepUntil = -1;
  output.forEach((l, i) => {
    if (ERROR.test(l)) keepUntil = i + CONTEXT;
    if (i > keepUntil) return (block = undefined);
    if (!block) blocks.push((block = []));
    block.push(l);
  });
  return blocks.map((b) => b.join("\n"));
}

export function buildReport(name, result) {
  const report = commandReport(name, result);
  const output = [...lines(result.stdout), ...lines(result.stderr)].filter((l) => !NOISE.test(l));
  if (result.timedOut || result.exit === null) return report;
  if (result.exit === 0) return { status: report.status, failures: [], lines: output.slice(-15) };
  const failures = errorBlocks(output);
  return { status: report.status, failures, lines: failures.length ? [] : output.slice(-30) };
}

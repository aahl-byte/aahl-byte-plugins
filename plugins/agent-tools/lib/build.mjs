// A build's output cut to what an agent acts on, and which code a checkout's build output was last built from.
import fs from "node:fs";
import path from "node:path";
import { passKey } from "./passed.mjs";
import { commandReport, lines } from "./shape.mjs";
import { workingTreeId } from "./tree.mjs";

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

/** Kept beside the ledger, one file per checkout. */
const lastBuildFile = (ctx) => path.join(path.dirname(ctx.ledger), "built", `${passKey([ctx.cwd])}.json`);

/** What a build is kept under: the checkout's working tree, the command and its env; null when git can't name the tree. */
export function buildKey(ctx, argv, env = {}) {
  const tree = workingTreeId(ctx.cwd);
  return tree ? passKey([tree, argv, env]) : null;
}

/** Whether the checkout's build output came from the build `key` names, with nothing built in the checkout since. */
export function builtAlready(ctx, key) {
  if (!key) return false;
  try {
    return JSON.parse(fs.readFileSync(lastBuildFile(ctx), "utf8")).key === key;
  } catch {
    return false;
  }
}

/** Records the build just run in the checkout under `key`. */
export function keepBuild(ctx, key) {
  if (!key) return forgetBuild(ctx);
  fs.mkdirSync(path.dirname(lastBuildFile(ctx)), { recursive: true });
  fs.writeFileSync(lastBuildFile(ctx), JSON.stringify({ key }));
}

/** Drops the checkout's record, so the next build-first call builds: a failed build, or one another tool ran. */
export function forgetBuild(ctx) {
  fs.rmSync(lastBuildFile(ctx), { force: true });
}

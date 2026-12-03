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

/** Written inside the build output, so an output deleted or emptied by another build loses it. */
const MARKER = ".agent-tools-build.json";

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

/** What a build is kept under: the checkout's working tree, the command and its env; null when git can't name the tree. */
export function buildKey(ctx, argv, env = {}) {
  const tree = workingTreeId(ctx.cwd);
  return tree ? passKey([tree, argv, env]) : null;
}

/**
 * Whether the output folder `out` still holds the build `key` names: the checkout's record, the marker inside the
 * output and the output's mtime all agree. False with no `out`, since then nothing shows the output survived.
 */
export function builtAlready(ctx, key, out) {
  if (!key || !out) return false;
  const dir = path.resolve(ctx.cwd, out);
  const kept = readJson(lastBuildFile(ctx));
  const stat = fs.statSync(dir, { throwIfNoEntry: false });
  return kept?.key === key && readJson(path.join(dir, MARKER))?.key === key && stat?.mtimeMs === kept.outMtimeMs;
}

/** Records the build just run in the checkout under `key`, marking its output folder `out`; with no output, forgets instead. */
export function keepBuild(ctx, key, out) {
  const dir = out && path.resolve(ctx.cwd, out);
  if (!key || !dir || !fs.existsSync(dir)) return forgetBuild(ctx);
  fs.writeFileSync(path.join(dir, MARKER), JSON.stringify({ key }));
  fs.mkdirSync(path.dirname(lastBuildFile(ctx)), { recursive: true });
  fs.writeFileSync(lastBuildFile(ctx), JSON.stringify({ key, outMtimeMs: fs.statSync(dir).mtimeMs }));
}

/** Drops the checkout's record, so the next build-first call builds: a failed build, or one another tool ran. */
export function forgetBuild(ctx) {
  fs.rmSync(lastBuildFile(ctx), { force: true });
}

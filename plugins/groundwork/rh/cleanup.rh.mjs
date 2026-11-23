#!/usr/bin/env node
// The cleanup runner harness: reports what got past the doors, triages it, cleans each real item in a fresh
// no-shell session, has an independent evaluator judge each PR, and turns evidenced findings into observations.
import fs from "node:fs";
import path from "node:path";
import { cleaningList, fromAnswer, triageSchema, validateTriage } from "../lib/cleanup/triage.mjs";
import { readConfig, readConfigAt } from "../lib/config.mjs";
import { checkedSession, pick } from "../lib/sessions.mjs";
import {
  MINUTE,
  PLUGIN,
  brief,
  commitSubject,
  gateEnv,
  hasChanges,
  mainCheckout,
  nextRound,
  parseArgs,
  realIo,
  roundRecords,
  runGate,
  runMain,
  sessionSettings,
  settingsSpec,
  ship,
  tail,
  worktrees,
} from "../lib/rh.mjs";

export const meta = {
  why: "Runs a cleanup round end to end with every git step in code, so sessions only edit files and each item gets a fresh cleaner and an independent evaluator.",
  layer: "verify",
  takes: ["run-cleanup-round"],
};

export const CLEANER_SCHEMA = {
  type: "object",
  properties: {
    outcome: { type: "string", enum: ["changed", "no-change"] },
    subject: {
      type: "string",
      pattern: "^[a-z]+(\\([^)]+\\))?!?: \\S",
      maxLength: 100,
      description: "a conventional commit subject, e.g. refactor(findings): fold parseId copies into lib/api/ids",
    },
    changes: { type: "array", items: { type: "string" }, description: "one bullet per concept, each opening on the operation" },
    behavior: { type: "string", description: "the tests and checks that show behavior is unchanged, with results" },
    flags: { type: "array", items: { type: "string" }, description: "ids of flags added or tuned in doors/flags.json" },
    notes: { type: "string", description: "what you could not do or verify" },
  },
  required: ["outcome", "subject", "changes", "behavior"],
  additionalProperties: false,
};

export const VERDICT_SCHEMA = {
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["PASS", "FAIL"] },
    summary: { type: "string", description: "one line" },
    findings: {
      type: "array",
      items: {
        type: "object",
        properties: {
          claim: { type: "string" },
          evidence: {
            type: "object",
            properties: { kind: { type: "string", enum: ["command", "screenshot", "behavior"] }, detail: { type: "string", minLength: 1 } },
            required: ["kind", "detail"],
            additionalProperties: false,
          },
        },
        required: ["claim", "evidence"],
        additionalProperties: false,
      },
    },
    checked: { type: "array", items: { type: "string" }, description: "each command run, with its result" },
  },
  required: ["verdict", "summary", "findings", "checked"],
  additionalProperties: false,
  if: { properties: { verdict: { const: "FAIL" } } },
  then: { properties: { findings: { minItems: 1 } } },
};

/** PASS, FAIL with evidenced findings, or INVALID: a FAIL with no evidence is not a verdict. */
export function checkVerdict(v) {
  if (!v || (v.verdict !== "PASS" && v.verdict !== "FAIL")) return "INVALID";
  if (v.verdict === "PASS") return "PASS";
  const evidenced = (v.findings ?? []).filter((f) => f?.evidence?.detail?.trim());
  return evidenced.length ? "FAIL" : "INVALID";
}

const REPORT_SCRIPT = path.join(PLUGIN, "lib", "cleanup", "report.mjs");
const INLINE_DIFF_BYTES = 60_000;

export const SESSIONS = {
  triage: { tools: ["Read", "Grep", "Glob"], model: "opus", effort: "high", timeoutMin: 90 },
  clean: { role: "cleanup", model: "opus", effort: "high", timeoutMin: 120 },
  evaluate: { role: "verify", model: "fable", effort: "high", timeoutMin: 150 },
};

export const STAGES = [
  { stage: "report", by: "code", does: "lib/cleanup/report.mjs on a detached checkout of the cleanup base" },
  { stage: "triage", by: "session", brief: "briefs/cleanup-triage.md", returns: "each item real or pedantic, with a reason and a plan", ...SESSIONS.triage },
  { stage: "check", by: "code", does: "the triage validated against the report; a rejected one gets one fresh session" },
  { stage: "clean", by: "session", each: "real item", worktree: true, brief: "briefs/cleanup-clean.md", returns: "CLEANER_SCHEMA", ...SESSIONS.clean },
  { stage: "gate", by: "code", does: "the gate on the worktree, then commit, push and a PR into the cleanup branch" },
  { stage: "evaluate", by: "session", each: "PR", brief: "briefs/cleanup-evaluate.md", returns: "VERDICT_SCHEMA", ...SESSIONS.evaluate },
  { stage: "record", by: "code", does: "merge on PASS; one line per item in .groundwork/rounds/cleanup/runs.jsonl; evidenced findings become observations" },
];

function itemBlock(entry) {
  const { item } = entry;
  const out = [
    "## Your item",
    "",
    `id: ${item.id}`,
    `kind: ${item.kind}`,
    `title: ${item.title}`,
    `files: ${item.files.join(", ") || "(none listed)"}`,
    `size: ${item.size.files} files, ${item.size.lines} lines`,
    "",
    "evidence:",
    ...item.evidence.map((e) => (e.includes("\n") ? "```\n" + e + "\n```" : `- ${e}`)),
  ];
  if (item.fragment) out.push("", "one copy:", "```", item.fragment, "```");
  if (item.fix) out.push("", `suggested fix: ${item.fix}`);
  out.push("", "## Triage", "", `reason: ${entry.reason}`, `plan: ${entry.plan}`);
  return out.join("\n");
}

function summaryMarkdown({ round, report, triage, plan, outcomes }) {
  const verdicts = { real: 0, pedantic: 0, question: 0 };
  for (const t of triage.items) {
    verdicts[t.verdict] += 1;
    if (t.question) verdicts.question += 1;
  }
  const out = [
    `# Cleanup ${round}`,
    "",
    `report at ${report.head ?? "(no head)"}: ${report.items.length} items (${Object.entries(report.sections).map(([k, s]) => `${k} ${s.count}`).join(", ")})`,
    `triage: ${verdicts.real} real (${verdicts.question} waiting on a question), ${verdicts.pedantic} pedantic`,
    "",
    "## Plan",
    "",
    ...plan.map((p, i) => `${i + 1}. \`${p.id}\` ${p.item.title}: ${p.plan}`),
    "",
  ];
  const questions = triage.items.filter((t) => t.question);
  if (questions.length) out.push("## Waiting on a question", "", ...questions.map((t) => `- \`${t.id}\`: ${t.question}`), "");
  if (outcomes.length) {
    out.push("## Outcomes", "", "| item | outcome | gate | verdict | PR | clean $ | eval $ | minutes |", "|---|---|---|---|---|---|---|---|");
    for (const o of outcomes) {
      const minutes = ((o.clean?.durationMs ?? 0) + (o.evaluate?.durationMs ?? 0)) / MINUTE;
      out.push(
        `| \`${o.item}\` | ${o.outcome} | ${o.gate ? (o.gate.pass ? "pass" : "fail") : "-"} | ${o.evaluate?.verdict ?? "-"} | ${o.pr ?? "-"} | ${o.clean?.costUsd?.toFixed(2) ?? "-"} | ${o.evaluate?.costUsd?.toFixed(2) ?? "-"} | ${minutes.toFixed(1)} |`
      );
    }
    out.push("");
  }
  return out.join("\n");
}

/** An evaluator's evidenced findings as observations, so a mistake cleaners repeat reaches the tune harness. */
function recordFindings(repo, o, entry, at) {
  const findings = (o.evaluate?.findings ?? []).filter((f) => f?.evidence?.detail?.trim());
  if (!findings.length) return;
  const dir = path.join(repo, ".groundwork", "observations");
  fs.mkdirSync(dir, { recursive: true });
  const lines = findings.map((f, n) => ({
    at,
    source: "cleanup",
    key: `cleanup:${o.round}:${o.item}:${n + 1}`,
    ...(entry.item.files[0] ? { file: entry.item.files[0] } : {}),
    what: f.claim,
    evidence: f.evidence,
    ref: { round: o.round, item: o.item, pr: o.pr },
  }));
  fs.appendFileSync(path.join(dir, "cleanup.jsonl"), lines.map((l) => JSON.stringify(l) + "\n").join(""));
}

/** Runs one cleanup round. `io` supplies run, session, now and log, so tests can stand in for the world. */
export async function runCleanup(opts, io = realIo()) {
  const repo = opts.repo;
  await io.run("git", ["fetch", "--quiet", "origin"], { cwd: repo });
  const base = opts.base ?? readConfig(repo).cleanup?.base ?? "origin/cleanup";
  const cfg = await readConfigAt(io, repo, base);
  const prBase = cfg.cleanup?.prBase ?? base.replace(/^origin\//, "");
  const settings = sessionSettings("cleanup", SESSIONS, cfg);
  const round = opts.round ?? nextRound(opts.out ?? path.join(repo, ".groundwork", "rounds", "cleanup"));
  const rec = roundRecords(repo, "cleanup", round, opts.out);
  const wts = worktrees(io, repo, cfg, base);

  const reuse = (file) => fs.existsSync(file) && path.resolve(file) !== path.resolve(rec.file(path.basename(file)));
  if (opts.report) {
    for (const f of ["report.json", "report.md"]) if (reuse(path.join(opts.report, f))) fs.copyFileSync(path.join(opts.report, f), rec.file(f));
  }
  let reportTree = !opts.report || !opts.triage ? await wts.createDetached(`cleanup-${round}`) : null;

  try {
    if (!opts.report) {
      io.log(`${round}: report on ${base}`);
      const r = await io.run(process.execPath, [REPORT_SCRIPT, "--repo", reportTree, "--out", rec.dir], { cwd: reportTree, timeoutMs: 15 * MINUTE });
      if (r.exit !== 0) throw new Error(`report failed: ${tail(r.stderr || r.stdout, 10)}`);
      io.log(tail(r.stdout, 5));
    }
    const report = JSON.parse(fs.readFileSync(rec.file("report.json"), "utf8"));

    let triage;
    if (opts.triage) {
      triage = JSON.parse(fs.readFileSync(opts.triage, "utf8"));
      const errors = validateTriage(triage, report);
      if (errors.length) throw new Error(`${opts.triage} is invalid: ${errors.slice(0, 5).join("; ")}`);
    } else {
      const s = settings.triage;
      io.log(`${round}: triage session (${s.model}, ${s.effort})`);
      const prompt = [
        brief("cleanup-triage"),
        "## This round",
        "",
        `The report is ${rec.file("report.md")}, with every field in ${rec.file("report.json")}.`,
        `The current directory is a read-only checkout of ${base} at ${report.head}. Return the triage as structured output.`,
      ].join("\n");
      const accept = (answer) => {
        const candidate = fromAnswer(answer, report);
        const errors = validateTriage(candidate, report);
        return errors.length ? { errors } : { value: candidate };
      };
      const r = await checkedSession(
        io,
        { kind: "triage", cwd: reportTree, ...settingsSpec(s), schema: triageSchema(report), addDirs: [rec.dir], prompt, logFile: rec.sessionLog("triage") },
        accept
      );
      if (!r.ok) throw new Error(`triage is invalid after ${r.sessions.length} sessions: ${r.errors.slice(0, 5).join("; ")}`);
      triage = { round, head: report.head, items: r.value.items, session: pick(r.session) };
    }
    rec.write("triage.json", triage);

    const plan = cleaningList(triage, report, opts.items);
    rec.write("plan.json", { round, head: report.head, items: plan.map((p) => ({ id: p.id, kind: p.item.kind, title: p.item.title, size: p.item.size, reason: p.reason, plan: p.plan })) });
    const outcomes = [];
    const writeSummary = () => rec.write("summary.md", summaryMarkdown({ round, report, triage, plan, outcomes }));
    writeSummary();
    io.log(`${round}: ${plan.length} items to clean${opts.dryRun ? " (dry run: stopping here)" : ""}`);
    if (opts.dryRun) return { roundDir: rec.dir, plan, outcomes };

    if (reportTree && !opts.keep) {
      await wts.remove(`cleanup-${round}`);
      reportTree = null;
    }
    for (const entry of plan) {
      const outcome = await cleanItem(entry);
      outcomes.push(outcome);
      rec.append(outcome);
      recordFindings(repo, outcome, entry, outcome.finished);
      writeSummary();
      io.log(`${round}: ${entry.id} ${outcome.outcome}${outcome.pr ? ` ${outcome.pr}` : ""}`);
    }
    return { roundDir: rec.dir, plan, outcomes };
  } finally {
    if (reportTree && !opts.keep) await wts.remove(`cleanup-${round}`).catch((e) => io.log(e.message));
  }

  async function cleanItem(entry) {
    const o = {
      ts: io.now().toISOString(),
      round,
      item: entry.id,
      kind: entry.item.kind,
      title: entry.item.title,
      size: entry.item.size,
      triage: { verdict: entry.verdict, reason: entry.reason, plan: entry.plan },
    };
    let keep = false;
    try {
      o.branch = await wts.freshName(`cleanup-${entry.id}`);
      o.worktree = await wts.create(o.branch);
      const wt = o.worktree;
      const clean = await io.session({
        kind: "clean",
        cwd: wt,
        ...settingsSpec(settings.clean),
        schema: CLEANER_SCHEMA,
        addDirs: [rec.dir],
        env: gateEnv(cfg, base),
        prompt: [brief("cleanup-clean"), itemBlock(entry), "", `The round's report is ${rec.file("report.md")}.`].join("\n"),
        logFile: rec.sessionLog(`${o.branch}.clean`),
      });
      const said = clean.structured ?? {};
      o.clean = { ...pick(clean), outcome: said.outcome ?? null, subject: said.subject ?? null, changes: said.changes ?? [], behavior: said.behavior ?? null, flags: said.flags ?? [], notes: said.notes ?? null };
      if (!clean.structured) {
        o.outcome = "clean-failed";
        keep = true;
        return o;
      }
      if (said.outcome === "no-change" || !(await hasChanges(io, wt))) {
        o.outcome = "no-change";
        keep = await hasChanges(io, wt);
        return o;
      }

      o.gate = await runGate(io, cfg, wt, base);
      if (!o.gate.pass) {
        o.outcome = "gate-failed";
        keep = true;
        return o;
      }

      const subject = commitSubject(said.subject, `refactor(cleanup): ${said.subject || entry.item.title}`);
      const body = [
        `- cleaning \`${entry.id}\`: ${entry.item.title}`,
        `- triaged real: ${entry.reason}`,
        ...(said.changes ?? []).map((ch) => `- ${ch}`),
        ...(said.flags?.length ? [`- tuning flags: ${said.flags.join(", ")}`] : []),
        `- keeping behavior: ${said.behavior ?? "(cleaner gave no evidence)"}`,
      ].join("\n");
      o.pr = await ship(io, wt, { branch: o.branch, prBase, subject, bullets: said.changes ?? [], body });

      const diff = (await io.run("git", ["diff", `${base}...HEAD`], { cwd: wt })).stdout;
      const diffFile = rec.file(`${o.branch}.diff`);
      fs.writeFileSync(diffFile, diff);
      const inline = Buffer.byteLength(diff) <= INLINE_DIFF_BYTES ? diff : `${diff.slice(0, INLINE_DIFF_BYTES)}\n[cut; the whole diff is ${diffFile}]`;
      const evaluation = await io.session({
        kind: "evaluate",
        cwd: wt,
        ...settingsSpec(settings.evaluate),
        schema: VERDICT_SCHEMA,
        addDirs: [rec.dir],
        prompt: [
          brief("cleanup-evaluate"),
          itemBlock(entry),
          "",
          "## The cleaner's account",
          "",
          ...(said.changes ?? []).map((ch) => `- ${ch}`),
          `behavior: ${said.behavior ?? "(none given)"}`,
          "",
          `## The PR: ${o.pr}`,
          "",
          "```diff",
          inline,
          "```",
        ].join("\n"),
        logFile: rec.sessionLog(`${o.branch}.evaluate`),
      });
      const v = evaluation.structured ?? {};
      o.evaluate = { ...pick(evaluation), verdict: checkVerdict(evaluation.structured), summary: v.summary ?? null, findings: v.findings ?? [], checked: v.checked ?? [] };

      if (o.evaluate.verdict === "PASS") {
        const merged = await io.run("gh", ["pr", "merge", o.pr, "--merge"], { cwd: wt });
        o.merged = merged.exit === 0;
        o.outcome = o.merged ? "merged" : "merge-failed";
        if (!o.merged) o.error = tail(merged.stderr || merged.stdout, 10);
      } else {
        o.merged = false;
        o.outcome = "left-open";
      }
      return o;
    } catch (err) {
      o.outcome = "error";
      o.error = err.message;
      keep = true;
      return o;
    } finally {
      o.finished = io.now().toISOString();
      if (o.worktree && !keep && !opts.keep) await wts.remove(o.branch).catch((e) => (o.cleanupError = e.message));
    }
  }
}

export const HELP = `groundwork cleanup: report, triage, and one fresh cleaner and evaluator per real item

  node cleanup.rh.mjs [--repo <main checkout>] [--round <name>] [--out <dir>] [--base <ref>]
                      [--dry-run] [--items <id,id>] [--report <round dir>] [--triage <file>] [--keep]

  --repo     the repo's main checkout (default: the one holding the current directory)
  --round    the round's name (default: round-N, one past the highest)
  --out      where rounds are written (default: <repo>/.groundwork/rounds/cleanup)
  --base     the ref cleanup builds on (default: cleanup.base in the config); the config is read from it
  --dry-run  report and triage only
  --items    clean only these triaged-real ids, in this order
  --report   reuse <dir>/report.json instead of making a report
  --triage   reuse a triage file instead of running a triage session
  --keep     keep every worktree`;

async function main(argv) {
  const opts = parseArgs(argv, { lists: ["--items"], files: ["--report", "--triage"] });
  if (opts.help) {
    console.log(HELP);
    return 0;
  }
  opts.repo = mainCheckout(opts.repo ?? process.cwd());
  const { roundDir, plan, outcomes } = await runCleanup(opts);
  console.log(`cleanup: ${plan.length} planned, ${outcomes.length} ran; summary ${path.join(roundDir, "summary.md")}`);
  return outcomes.some((o) => o.outcome === "error") ? 1 : 0;
}

runMain("cleanup", import.meta.url, main);

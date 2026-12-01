// groundwork observe: collect misses into the observation ledger, or read the ledger back.
import { parseArgs } from "node:util";
import { checkoutRoot, mainCheckout } from "../checkout.ts";
import { readConfig } from "../config.ts";
import { collect, describeCollected } from "./collect.ts";
import { SOURCES, isSource, readObservations, type Source } from "./ledger.ts";
import type { Observation } from "../tune/types.ts";

const HELP = `groundwork observe: gather an agent's misses into one ledger

  groundwork observe [--since <days>] [--source <s>]
      append each new miss from todo and requests to .groundwork/observations/<source>.jsonl
      in the main checkout; a key already there is never appended again
  groundwork observe --read [--since <days>] [--source <s>] [--json]
      every recorded miss, newest first; --json prints {"observations": [...]}

Sources: ${SOURCES.join(", ")}. Collect reads the ones in observe.sources (all by default);
gate, reviews and cleanup are appended by their writers, and transcripts are not collected.
--since on collect defaults to observe.sinceDays. Counts go to stderr. specs/OBSERVE.md is the contract.`;

const DAY_MS = 24 * 60 * 60 * 1000;

export async function observeCommand(argv: string[]): Promise<number> {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(HELP);
    return 0;
  }
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      strict: true,
      options: { read: { type: "boolean" }, json: { type: "boolean" }, since: { type: "string" }, source: { type: "string" }, repo: { type: "string" } },
    }));
  } catch (e) {
    console.error(`groundwork observe: ${(e as Error).message}`);
    return 2;
  }
  if (values.since !== undefined && !(Number(values.since) > 0)) {
    console.error(`groundwork observe: --since takes a number of days, not ${values.since}`);
    return 2;
  }
  if (values.source !== undefined && !isSource(values.source)) {
    console.error(`groundwork observe: --source is one of ${SOURCES.join(", ")}, not ${values.source}`);
    return 2;
  }
  try {
    const checkout = checkoutRoot(values.repo ?? process.cwd());
    const cfg = readConfig(checkout);
    const main = mainCheckout(checkout);
    const days = values.since === undefined ? undefined : Number(values.since);
    if (values.read) return read(main, values.source ? [values.source as Source] : SOURCES, cutoff(days), values.json === true);
    const sources = values.source ? [values.source as Source] : configuredSources(cfg.observe?.sources);
    for (const c of collect(main, sources, { since: cutoff(days ?? cfg.observe?.sinceDays) })) console.error(describeCollected(c));
    return 0;
  } catch (e) {
    console.error(`groundwork observe: ${(e as Error).message}`);
    return 1;
  }
}

function read(main: string, sources: Source[], since: Date | null, json: boolean): number {
  const { observations, unreadable } = readObservations(main, sources, since);
  for (const at of unreadable) console.error(`skipping the unreadable observation at ${at}`);
  if (json) console.log(JSON.stringify({ observations }, null, 2));
  else for (const o of observations) console.log(describeObservation(o));
  console.error(`${observations.length} observation${observations.length === 1 ? "" : "s"}`);
  return 0;
}

const cutoff = (days: number | undefined): Date | null => (days === undefined ? null : new Date(Date.now() - days * DAY_MS));

/** observe.sources from the config, every source when it is absent; an unknown name is a config error. */
function configuredSources(names: string[] | undefined): Source[] {
  if (!names) return SOURCES;
  const unknown = names.filter((n) => !isSource(n));
  if (unknown.length) throw new Error(`observe.sources names ${unknown.join(", ")}; each is one of ${SOURCES.join(", ")}`);
  return names as Source[];
}

function describeObservation(o: Observation): string {
  const where = o.file ? `  ${o.file}${o.line ? `:${o.line}` : ""}` : "";
  const what = o.rule ? ` [${o.rule}]` : o.tool ? ` [${o.tool}]` : "";
  return `${o.at}  ${o.source}  ${o.what}${what}${where}`;
}

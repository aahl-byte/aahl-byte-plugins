// Port blocks: each worktree leases the first block no live worktree holds and nothing is bound to.
import net from "node:net";
import path from "node:path";
import { withLock } from "./lock.ts";
import { listTrees, Refusal, writeLease, type Lease, type Place } from "./place.ts";
import type { PortsConfig } from "../types.ts";

const LEASE_WAIT_MS = 30_000;

/** The block layout, with the defaults init writes. */
export const blocksOf = (ports: PortsConfig) => ({ from: ports.from ?? 3100, step: ports.step ?? 10, blocks: ports.blocks ?? 80 });

/** Leases a block for the worktree at `treePath` and records it in its wt.json, under a lock so no two trees share one. */
export async function leasePort(place: Place, ports: PortsConfig, treePath: string, lease: Omit<Lease, "port">): Promise<number> {
  const port = await withLock(path.join(place.dir, ".ports.lock"), LEASE_WAIT_MS, async () => {
    const free = await firstFreeBlock(place, ports);
    writeLease(treePath, { ...lease, port: free });
    return free;
  });
  if (port === "held") throw new Refusal(`another groundwork wt new held the port lock for ${LEASE_WAIT_MS / 1000}s; try again`);
  return port;
}

async function firstFreeBlock(place: Place, ports: PortsConfig): Promise<number> {
  const { from, step, blocks } = blocksOf(ports);
  const held = new Set(listTrees(place).map((t) => t.lease?.port));
  for (let i = 0; i < blocks; i++) {
    const start = from + i * step;
    if (held.has(start)) continue;
    if (await nothingBound(start, step)) return start;
  }
  throw new Refusal(`all ${blocks} port blocks from ${from} are held or bound; run groundwork wt gc, or raise worktrees.ports.blocks`);
}

async function nothingBound(start: number, count: number): Promise<boolean> {
  const ports = Array.from({ length: count }, (_, i) => start + i);
  return (await Promise.all(ports.map(canListen))).every(Boolean);
}

/** Listens on every interface for a moment: it fails when anything holds the port on any address. */
function canListen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen({ port, exclusive: true }, () => server.close(() => resolve(true)));
  });
}

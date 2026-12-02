// The worktree's own port, from the project config's e2e.port command, so parallel worktrees never share a server.
import { fill, need } from "./config.mjs";

export async function worktreePort(ctx) {
  const [program, ...args] = fill(need(ctx.config, "e2e.port"), ctx.cwd);
  const found = await ctx.run({ program, args, timeoutMs: 30_000 });
  const port = found.stdout.trim();
  if (found.exit !== 0 || !/^\d+$/.test(port)) throw new Error(`the port command (${[program, ...args].join(" ")}) printed no port: ${found.stderr.trim()}`);
  return port;
}

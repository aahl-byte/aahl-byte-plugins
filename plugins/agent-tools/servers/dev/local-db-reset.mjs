import { defineTool } from "../../lib/tool.mjs";
import { resetSessionClone } from "../../lib/lease.mjs";

export const meta = {
  why: "Lets a session throw away what it did to its database clone and start again from the pool's base, without a shell.",
  layer: "type",
  takes: ["write-local-db"],
};

export default defineTool({
  name: "LocalDb_Reset",
  description:
    "Give this session's database clone back and lease a fresh one in its place, so LocalDb_Read, LocalDb_Write and db: session runs start again from the pool's base. " +
    "Everything written to the old clone is gone.",
  input: {},
  meta,
  async handle(_input, ctx) {
    const lease = await resetSessionClone(ctx);
    return { exit: 0, text: `LocalDb_Reset: the session now holds a fresh clone, ${lease.identity}` };
  },
});

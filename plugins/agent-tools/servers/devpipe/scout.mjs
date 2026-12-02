import { z } from "zod";
import { arg, defineTool, within } from "../../lib/tool.mjs";
import { devpipeTools } from "../../lib/devpipe.mjs";

export const meta = {
  why: "Gives an agent with no Agent tool a cheap read-only scout that searches a folder and returns file:line pointers, so a broad search stays out of the agent's own context.",
  layer: "type",
  takes: ["scout-code"],
};

export default defineTool({
  name: "Devpipe_Scout",
  description:
    "Ask a cheap read-only scout a question about the code in a folder of your working directory. It searches and returns file:line pointers with short excerpts. " +
    "haiku for finding where something lives; sonnet when the answer takes reading and judgement.",
  input: {
    model: z.enum(["haiku", "sonnet"]).describe("haiku to locate, sonnet to read and judge"),
    folder: arg("the folder to search, relative to your working directory; . for all of it"),
    question: arg("what to find out"),
  },
  meta,
  readOnly: true,
  command({ model, folder, question }, ctx) {
    within(ctx.cwd, folder);
    return { program: `${devpipeTools(ctx.env)}/scout.sh`, args: [model, folder, question], timeoutMs: 15 * 60 * 1000 };
  },
});

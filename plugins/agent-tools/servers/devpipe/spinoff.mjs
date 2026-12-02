import { z } from "zod";
import { defineTool, text } from "../../lib/tool.mjs";
import { devpipeTools, todoId } from "../../lib/devpipe.mjs";

export const meta = {
  why: "Lets a stage agent report a problem its todo does not cover to devpipe's spin-off gate, which decides what happens to it and replies with what the agent does next.",
  layer: "type",
  takes: ["report-spinoff"],
};

export default defineTool({
  name: "Devpipe_Spinoff",
  description:
    "Report a problem your todo does not cover. A gate decides whether to fix it here, drop it, queue it as its own todo, or send it on, and replies with what to do; follow that reply. " +
    "text: what you saw, where, and how to reproduce it. findings: what your task has established so far.",
  input: {
    todo: todoId("the todo you are working, e.g. SR-1234"),
    from: z.enum(["understand", "design", "build", "verify", "package"]).describe("your stage"),
    title: text("a one-line title for the problem"),
    text: text("what you saw, where, and how to reproduce it"),
    findings: text("what your task has established so far").optional(),
  },
  meta,
  outward: true,
  command({ todo, from, title, text, findings }, ctx) {
    const options = [`--from=${from}`, `--title=${title}`, `--text=${text}`, ...(findings ? [`--findings=${findings}`] : []), `--worktree=${ctx.cwd}`];
    return { program: "node", args: [`${devpipeTools(ctx.env)}/spinoff.mjs`, "ask", todo, ...options], timeoutMs: 20 * 60 * 1000 };
  },
});

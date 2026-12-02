import { defineTool } from "../../lib/tool.mjs";
import { appCommand, browserSession, ensureApp, signIn } from "../../lib/app.mjs";
import { appPath } from "../../lib/app-args.mjs";
import { buildReport } from "../../lib/build.mjs";
import { commandReport } from "../../lib/shape.mjs";

export const meta = {
  why: "Starts the worktree's app on the session's database clone and opens a browser fenced to it, so an agent can look at its work in the running app without a shell.",
  layer: "type",
  takes: ["drive-app"],
};

export default defineTool({
  name: "App_Open",
  description:
    "Start this worktree's app, on this session's database clone so LocalDb_Write setup shows, and open a headless browser on it at path. " +
    "The app builds first when the project says so; a failed build ends the call with its errors. When the project gates its pages, the browser is signed in as the test user. " +
    "The app and browser stay up until App_Close or the session ends. " +
    "Then App_Snapshot shows the page and its element refs, and App_Click, App_Fill, App_Press and App_Goto act on it.",
  input: { path: appPath("the page to open, e.g. /history; the home page when omitted").optional() },
  meta,
  async command({ path }, ctx) {
    const started = await ensureApp(ctx);
    if (started.built) return { done: { ...started.built, step: "build" } };
    const open = appCommand(ctx, "open", browserSession(ctx), `--port=${started.port}`, ...(path ? [`--path=${path}`] : []));
    if (!ctx.config.app?.signIn) return open;
    // A gated app: open the browser, sign it in, then show the page asked for, now signed in.
    const opened = await ctx.run(open);
    if (opened.exit !== 0) return { done: { ...opened } };
    await signIn(ctx, started.port);
    return appCommand(ctx, browserSession(ctx), "goto", path ?? "/");
  },
  shape(result) {
    return result.step === "build" ? buildReport("App_Open: build", result) : commandReport("App_Open", result);
  },
});

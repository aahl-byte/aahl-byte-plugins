#!/usr/bin/env node
// Keeps a session's app running for as long as the tool server that started it: starts the app in its own process
// group, prints "ready" once it answers, and stops the group when stdin closes, which happens when that server exits
// however it exits, or on SIGTERM. The plan arrives as one JSON argument; the app's env is this process's.
import { startGroup, stopGroup, waitReady } from "../lib/app-process.mjs";

export const meta = {
  why: "Ties a session's app server to the tool server that started it, so the app stops when the session ends even if nothing closes it.",
  layer: "type",
  takes: ["drive-app"],
};

const plan = JSON.parse(process.argv[2]);
const { child, log } = startGroup(plan.start, process.env);
let stopping;
const stop = () => (stopping ??= stopGroup(child).then(() => process.exit(0)));
process.stdin.on("end", stop);
process.stdin.on("error", stop);
process.stdin.resume();
process.on("SIGTERM", stop);
child.on("exit", (code) => {
  if (!stopping) process.exit(code ?? 1);
});

waitReady(`http://127.0.0.1:${plan.port}${plan.ready ?? "/"}`, child, plan.readyTimeoutSec ?? 180, log).then(
  () => console.log("ready"),
  async (e) => {
    console.log(`failed: ${JSON.stringify(e.message)}`);
    await stop();
  }
);

// Finds the devpipe install a harness runs from, named by DEVPIPE_HOME, and the folders devpipe keeps per todo.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { mainCheckout } from "./checkout.mjs";

/** A todo id such as SR-1234: one path segment, so it can name the todo's folder and nothing beside it. */
export const todoId = (description) =>
  z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, "must be a todo id such as SR-1234").refine((s) => !s.includes(".."), "must be a todo id").describe(description);

/** DEVPIPE_HOME; throws with the fix when it is unset or holds no devpipe. */
export function devpipeHome(env) {
  const home = env.DEVPIPE_HOME;
  if (!home) throw new Error("DEVPIPE_HOME is not set; the harness sets it to the devpipe install it runs from");
  if (!fs.existsSync(path.join(home, "tools"))) throw new Error(`DEVPIPE_HOME is ${home}, which has no tools folder`);
  return home;
}

/** DEVPIPE_HOME's tools folder. */
export const devpipeTools = (env) => path.join(devpipeHome(env), "tools");

/** The todo's artifact folder, by devpipe's own rule for the repo's main checkout. */
export async function todoArtifacts(ctx, todo) {
  const { todoDir } = await import(pathToFileURL(path.join(devpipeTools(ctx.env), "project.mjs")).href);
  return todoDir(await mainCheckout(ctx), todo, ctx.env);
}

/** Throws unless `p`, taken from cwd, lies inside one of `roots`. Returns p unchanged. */
export function inside(roots, p, cwd) {
  const abs = path.resolve(cwd, p);
  if (!roots.some((r) => abs === r || abs.startsWith(r + path.sep))) throw new Error(`${p} is outside ${roots.join(" and ")}`);
  return p;
}

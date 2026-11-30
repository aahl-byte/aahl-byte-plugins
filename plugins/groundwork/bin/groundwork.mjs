#!/usr/bin/env node
import { main } from "../lib/cli.ts";

export const meta = {
  why: "Gives people, session hooks and git hooks one entry into groundwork's engine.",
  layer: "check",
  takes: [],
};

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));

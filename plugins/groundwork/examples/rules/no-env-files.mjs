// Fails a change that adds an env file; .env.example is allowed (kind "paths").
// Taken from inspection-app's scripts/check.mjs.
export const rule = {
  id: "no-env-files",
  why: "Env files carry secrets and differ per environment.",
  layer: "check",
  kind: "paths",
  forbid: ["**/.env", "**/.env.*"],
  allow: ["**/.env.example"],
  fix: "git rm --cached <file>; add new variables to .env.example instead.",
  fixtures: {
    fails: [{ added: [".env.local"] }],
    passes: [{ added: [".env.example"] }],
  },
};

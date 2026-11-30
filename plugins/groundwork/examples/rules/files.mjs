// Rules about which files a change may add or edit. Two kinds in one category: "unchanged" for a
// file that must match the base branch, "paths" for files that must not be added. Taken from
// inspection-app's scripts/check.mjs.
//
// In a repo this file sits in .groundwork/rules/. The gate loads every rule in every category file
// and runs it on each change; `groundwork rules prove <id>` checks one rule against its fixtures.
export const rules = [
  {
    id: "tsconfig-untouched",
    why: "`next dev` with a custom build folder rewrites tsconfig.json, and that edit must never ship.",
    layer: "check",
    kind: "unchanged",
    paths: ["tsconfig.json"],
    fix: "git checkout <base> -- tsconfig.json",
    fixtures: {
      fails: [{ changed: ["tsconfig.json"] }],
      passes: [{ changed: ["src/app/page.tsx"] }],
    },
  },
  {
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
  },
];

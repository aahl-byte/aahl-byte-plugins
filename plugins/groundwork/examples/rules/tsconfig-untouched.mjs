// Fails a change that edits tsconfig.json, which must always match the base branch
// (kind "unchanged"). Taken from inspection-app's scripts/check.mjs.
export const rule = {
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
};

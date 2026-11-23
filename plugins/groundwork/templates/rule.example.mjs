// Skeleton: the shape of a repo rule in .groundwork/rules/.
export const rule = {
  id: "example-rule",
  why: "What goes wrong without this rule, in one sentence.",
  layer: "check",
  files: ["src/**/*.ts"],
  fix: "What to do instead, named so an agent can act on it.",
  fixtures: {
    fails: ["fixtures/example-rule/violation.ts"],
    passes: ["fixtures/example-rule/sanctioned.ts"],
  },
};

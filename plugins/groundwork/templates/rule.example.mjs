// Skeleton: the shape of a repo rule in .groundwork/rules/. examples/rules/ has one per kind.
export const rule = {
  id: "example-rule",
  why: "What goes wrong without this rule, in one sentence.",
  layer: "check",
  kind: "added-lines",
  files: ["src/**/*.ts"],
  match: /\bforbiddenCall\(/,
  fix: "What to do instead, named so an agent can act on it.",
  fixtures: {
    fails: [{ file: "src/example.ts", text: "forbiddenCall(id)" }],
    passes: [{ file: "src/example.ts", text: "sanctionedCall(id)" }],
  },
};

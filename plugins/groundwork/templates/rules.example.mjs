// Skeleton: a category file in .groundwork/rules/. The file name is the category; each entry is one
// rule, found everywhere by its id. examples/rules/ has a category file for each kind.
// The gate runs every rule on each change; `groundwork rules prove <id>` checks one against its
// fixtures: `fails` must fail and `passes` must pass.
export const rules = [
  {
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
  },
];

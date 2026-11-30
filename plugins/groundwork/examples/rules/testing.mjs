// Rules that keep the app testable. Taken from rosm, whose lint:testids script this wraps.
//
// In a repo this file sits in .groundwork/rules/. The gate loads every rule in every category file
// and runs it on each change; `groundwork rules prove <id>` checks one rule against its fixtures.
export const rules = [
  {
    id: "interactive-testids",
    why: "E2E specs select by data-testid; an interactive element without one gets selected by text and breaks on a copy change.",
    layer: "test",
    kind: "command",
    run: ["node", "scripts/lint-testids.mjs"],
    finding: /^(?<file>[^:]+):(?<line>\d+)\s+(?<message>.+)$/,
    fix: "Add a data-testid naming the element's job, e.g. data-testid=\"save-finding\".",
    fixtures: {
      fails: [{ file: "components/SaveBar.tsx", text: "<button onClick={save}>Save</button>" }],
      passes: [{ file: "components/SaveBar.tsx", text: "<button data-testid=\"save-finding\" onClick={save}>Save</button>" }],
    },
  },
];

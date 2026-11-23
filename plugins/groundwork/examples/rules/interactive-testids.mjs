// Runs rosm's own lint:testids script and turns each line it prints into a failure
// (kind "command"). Fails an interactive element that has no data-testid.
export const rule = {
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
};

// Fails a change that adds a comment naming a ticket. It reads only the lines the change adds
// (kind "added-lines"). Taken from inspection-app's scripts/check.mjs.
export const rule = {
  id: "no-ticket-ids-in-comments",
  why: "Code says what it does now; tickets live in Jira and history lives in git.",
  layer: "check",
  kind: "added-lines",
  files: ["**/*.{ts,tsx,mjs,js,scss,css}"],
  match: /(\/\/|\/\*|^\s*\*|\{\s*\/\*).*\b(SR|ITSM|CNS)-\d{2,}\b/,
  fix: "Say what the code does and drop the ticket id.",
  fixtures: {
    fails: [{ file: "src/lib/status.ts", text: "// SR-6126: skip the rollup when no findings" }],
    passes: [{ file: "src/lib/status.ts", text: "// Skip the rollup when a report has no findings." }],
  },
};

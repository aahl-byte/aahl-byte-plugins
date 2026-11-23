// Skeleton: the tool as an agent sees it, written later as an agent-tools tool file (defineTool, zod input).
export const meta = {"why": "Shows an agent each rule beside its enforcer.", "layer": "check", "takes": []};

export const spec = {
  "name": "Groundwork_RulesList",
  "description": "List the repo's rules, each with why it exists and what enforces it.",
  "input": {},
  "runs": "groundwork rules list --json",
  "readOnly": true
};

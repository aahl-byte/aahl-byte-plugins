// Skeleton: the tool as an agent sees it, written later as an agent-tools tool file (defineTool, zod input).
export const meta = {"why": "Lets a builder prove a new rule against the violation it came from.", "layer": "check", "takes": []};

export const spec = {
  "name": "Groundwork_RuleProve",
  "description": "Run one rule against its fixtures. Passes when the real violation fails and the sanctioned code passes; says which side was wrong otherwise.",
  "input": {
    "id": "the rule id"
  },
  "runs": "groundwork rules prove <id> --json",
  "readOnly": true
};

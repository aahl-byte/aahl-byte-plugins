// Skeleton: the tool as an agent sees it, written later as an agent-tools tool file (defineTool, zod input).
export const meta = {"why": "Shows the discovery message for unsigned code using a flagged pattern.", "layer": "check", "takes": []};

export const spec = {
  "name": "Groundwork_DoorsCheck",
  "description": "Each flag's authorities, every unsigned use with the flag's probing questions, and forged signatures.",
  "input": {
    "files": "optional: report only these files"
  },
  "runs": "groundwork doors check --json",
  "readOnly": true
};

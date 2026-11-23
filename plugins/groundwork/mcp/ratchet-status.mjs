// Skeleton: the tool as an agent sees it, written later as an agent-tools tool file (defineTool, zod input).
export const meta = {"why": "Shows violation counts against the baseline without letting an agent change it.", "layer": "check", "takes": []};

export const spec = {
  "name": "Groundwork_RatchetStatus",
  "description": "Current violation counts by rule against the baseline, with any new fingerprints and where they are.",
  "input": {},
  "runs": "groundwork ratchet --json",
  "readOnly": true
};

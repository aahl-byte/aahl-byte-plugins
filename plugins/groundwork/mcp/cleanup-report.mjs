// Skeleton: the tool as an agent sees it, written later as an agent-tools tool file (defineTool, zod input).
export const meta = {"why": "Gives a cleaner the round's report without a shell.", "layer": "verify", "takes": []};

export const spec = {
  "name": "Groundwork_CleanupReport",
  "description": "Duplicates, flag findings, raw interactive elements, unsigned requests and seed items for this worktree.",
  "input": {},
  "runs": "groundwork cleanup report --json",
  "readOnly": true
};

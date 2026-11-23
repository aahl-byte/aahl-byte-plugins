// Skeleton: the tool as an agent sees it, written later as an agent-tools tool file (defineTool, zod input).
export const meta = {"why": "Gives the convert classifier the misses to group.", "layer": "design", "takes": []};

export const spec = {
  "name": "Groundwork_Observations",
  "description": "Read the observation ledger: each miss with its source, file, rule or tool, and fix.",
  "input": {
    "since": "optional: days back",
    "source": "optional: gate | todo | requests | reviews | transcripts"
  },
  "runs": "groundwork observe --read --json",
  "readOnly": true
};

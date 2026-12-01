# Baselines

A baseline counts a rule's existing violations, so the gate fails only on new ones. In a repo there is
one file per rule category in the project store, `baselines/<category>.json`. Only `groundwork ratchet --update`
writes it, and only ever downward; the gate's ratchet step reads it.

Violations are keyed by fingerprint: the rule id plus a hash of the offending code with whitespace
normalized and the file and line left out. Moving code to another file keeps its fingerprint, so a
fix may span any files. `seen` lists where each fingerprint was last found, for people to read; the
ratchet ignores it. This sample is illustrative.

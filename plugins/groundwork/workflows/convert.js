export const meta = {
  "name": "groundwork-convert",
  "description": "Turn repeated mistake classes into enforcers built from and proven against the real violation",
  "whenToUse": "Run by /groundwork:tune after observe. Needs args {root, observations, ladder, repeats}.",
  "phases": [
    {
      "title": "Classify",
      "detail": "group observations into mistake classes seen at least `repeats` times"
    },
    {
      "title": "Choose",
      "detail": "the highest enforcer level that can stop each class"
    },
    {
      "title": "Build",
      "detail": "one builder per class in its own worktree, the real violation as fixture"
    },
    {
      "title": "Prove",
      "detail": "groundwork rules prove, then the repo gate"
    }
  ]
}

// Skeleton. Args: {root, observations, ladder, repeats}.
// Gate: every built enforcer passes its proof; the repo gate stays green and the ratchet does not rise.
throw new Error('groundwork-convert: skeleton, not built')

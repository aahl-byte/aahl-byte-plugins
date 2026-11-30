---
name: story-code
description: Load before writing, refactoring or reviewing code, and whenever a function can only be understood by opening the functions it calls. Covers the standard that every block of code tells its whole story at its own level, so its names and control flow alone say what it does, to what, and what happens on failure, with every decision that changes the outcome visible where it matters.
---

# Story code

Every block of code tells its whole story at its own level. Someone who reads only that block, meaning its names, its order and its branches, can say what it does, to what, and what happens when it fails, without opening any function it calls.

```ts
for (const item of plan.items) {
  if (alreadyDone(item)) continue
  const result = await runJob(item)
  await record(item, result)
}
```

This reads as "for each item, skip what's already done, run it, record the result." That sentence is the story, and nobody has to open `runJob` to get it.

## Lower layers add how, never a different what

Opening `runJob` should show *how* a job runs and nothing that contradicts the call site. Suppose `runJob` also quietly skips items that fail validation. Then the loop above told a false story, because a skip that decides the outcome was hidden one level down.

That rule leads to three working practices:

- **Make each decision visible where it matters.** If a skip, retry, early exit, swallowed error or side effect changes the block's outcome, it belongs in the block. Helpers group steps, but they don't hide decisions.
- **Name each call after what it does in the problem's terms.** The name says what happens, the arguments say to what, and the return value says what came of it. A name like `process` or `handle` forces the reader to go down a layer.
- **Keep one level of detail per block.** If `runJob(item)` sits next to byte-twiddling, the reader has to switch between levels mid-sentence, so move the low-level code down a layer.

## Fixing a block that hides its story

When a callee makes a decision the caller's story depends on, move the decision up: have the callee return what it found, and let the caller branch on it where the reader can see. Leave the decision inside only when it truly belongs to the callee's job, and then make the callee's name say so.

## Checks

- **Cover test.** Hide the body of every function this block calls. Can you still predict what happens for a given input, including when something fails?
- **Surprise test.** Does opening any callee reveal something the call site didn't announce? If it does, either rename the callee or move that behavior up to the call site.

---
title: Intent
summary: Tune any repo into an environment where an agent's work comes out small, proven and safe to run beside others, and the environment improves from its mistakes.
intent: >
  Review finds an agent's mistakes after the fact, one at a time. Infrastructure
  that owns a job removes the whole class: a tool that is the only way to do
  something, a gate the agent cannot skip, a check built from the mistake
  itself. groundwork makes that infrastructure portable, so any repo can be
  tuned rather than rebuilt by hand.
parent: null
children: []
sources:
  - README.md
tags: [intent]
---
# Intent

## The outcome

An agent with no shell works in a tuned repo unattended. What it hands back is:

- **small:** the sanctioned way, reused, with no second way added;
- **proven:** judged by a gate the agent cannot skip, from records rather than its own report;
- **self-sufficient:** every refusal names the fix, and a real decision parks one item, never the run;
- **safe beside others:** each agent in its own ready workspace.

When an agent makes the same mistake twice, the environment changes so the next agent cannot.

## What groundwork is not

- **Not a delivery pipeline.** devpipe orders and delivers work; groundwork is the environment it
  runs in.
- **Not app code or app rules.** Each repo keeps its own rules; groundwork provides the frame that
  runs, ratchets and proves them.
- **Not a set of habits.** Prose is the last resort, used only for judgement no check can make.

## Lineage

The idea that agent mistakes become checks, and the standard of small, proven work, come from
Lauren Tan's pstack (MIT). groundwork is a separate design and does not track it.

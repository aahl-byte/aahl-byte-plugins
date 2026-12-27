---
name: requirements
description: Load before writing or reviewing requirements, acceptance criteria, user stories, a todo's request, a PR's test plan, or any .feature file. Write them as Gherkin-style requirements (Given/When/Then), following the house standards here on naming, ownership, actions, undecided behaviour and file layout. Also load when a requirement reads as a wish ("should be fast", "handle errors gracefully") rather than something a person could confirm.
---

# Requirements

Write requirements as Gherkin-style scenarios. Every `Then` must be an outcome that someone who has never seen the code can check by using the system.

**A scenario is finished when it can become a test with nothing added.** Someone holding only the glossary and that scenario writes a test that passes on a correct system and fails on every plausible wrong one, including one where the When does nothing. They never have to ask or guess.

The rules below go beyond common Gherkin practice; follow each one.

When the requirements are ready for the user to read, load `requirements-board` and show them there. It is the default place to review and refine them.

## Ownership

Decide which thing owns each property before writing any step. Every scenario inherits that model, so one wrong owner makes every scenario built on it wrong, while each still reads as plausible.

- **Describe each Feature's thing by its parts.** "An account holds money for one or more customers. Each account has its own balance, overdraft limit and cards."
- **Create a thing from its name alone.** "When cust:ana opens acct:savings", then "Then acct:savings has bal:$0".
- **Attach each property in a scenario of its own.** Setting acct:savings's overdraft limit is one scenario; adding card:debit-1 to it is another.
- **State ownership in Givens as present fact.** "Given cust:ana holds acct:savings", not "Given cust:ana opened acct:savings".
- **Give a shared resource its own scenario.** A joint account held by cust:ana and cust:ben gets a scenario apart from a single-holder account.

## Undecided behaviour

- **Ask the owner instead of guessing a `Then`.** If nobody has decided what happens when both holders of a joint account withdraw at the same moment and together exceed the balance, ask; do not write that scenario.

## Nouns

- **Prefix every noun with its type**, unquoted: `cust:ana`, `acct:savings`, `card:debit-1`, `path:/exports/statement.csv`.
- **Prefix values too.** `amt:$40`, `bal:$60` and `limit:$200` are different kinds of thing even though all three are dollars.
- **Name a literal command as a noun.** `cmd:export --month 11`.
- **Give each thing a unique name, whatever its prefix.** `acct:savings` beside `prod:savings` sounds like one thing when spoken; rename one.

## Verbs

- **Leave verbs unprefixed.** The target's prefix already gives the verb its domain: "closes acct:savings", not "acct:closes acct:savings".
- **Use one verb for each action.** Once "close" is chosen, never write "remove" or "delete" for that action.
- **Use each verb for one action per kind of thing.** "Close" on an account always means the same action.

## The glossary

- **Put a glossary at the top of the requirements.** Every feature relies on it. For a folder of `.feature` files, that is the `legend` in `board.yaml`.
- **List every prefix in it with what it names.** "acct: a bank account".
- **Define in it every verb a reader could misread.** "close: an account stops taking transactions but keeps its history".
- **Define in it every sentence that states something.** Givens and Thens reuse those sentences word for word, so one step definition serves every scenario. Each entry gives the pattern, what it covers, and where a person sees it: "acct:<account> has bal:<amount>: the balance on page:account, after every finished transaction". For a list, say whether it is complete and whether its order matters. In `board.yaml`, list these sentences under `terms`, after the prefixes.
- **Give every measured prefix its tolerance.** "len: how long something lasts, equal within 0.1 s". A limit such as "fast" becomes a number: "within 2 s".

## Steps

- **Name the actor, the verb and the target in every When.** "When cust:ana withdraws amt:$40 from acct:savings", not "When a withdrawal is made".
- **Give each When exactly one action.** "When cust:ana opens acct:savings with limit:$200" is two actions and belongs in two scenarios.
- **Never use a pronoun in a step.** "Then acct:savings has bal:$60", not "Then it shows $60".
- **Title each scenario with the action under test.** "Withdraw more than the balance", not "Withdrawal is declined".

## Start, change and what stays

- **Put the whole starting state in the Givens.** Give the starting value of everything a Then checks. Whatever no Given mentions doesn't exist in the scenario, so if something else has to be there, name it.
- **Make each Then a change or a `still`.** A change is false before the When. Anything that must survive the When repeats its Given word for word, its table included, with only `still` added: "Given acct:savings has bal:$100", then "Then acct:savings still has bal:$100".
- **Include a change in every scenario.** With only `still` lines, a system that ignores the When passes. For a refusal, the change is what the actor is told: "Then page:transfer shows msg:"Not enough money"", and then "And acct:savings still has bal:$100".
- **Spell out a state the Givens only imply.** If the Givens together make a Then true already, it is a `still` line and needs its own Given.
- **Give complete values.** Write the whole list in order, the exact count or the final amount. "Then list:queue shows job:b, job:c", not "Then job:a is gone" or "Then list:queue is one shorter".
- **Choose values that expose a wrong result.** Put something before and after the thing that changes, give every amount a different value, and never expect a value that is also a default, a starting value or the result of a likely mistake.
- **Say which came first, and act on another one.** A system that always picks the first thing passes when the first is also the right one. State in the glossary that Givens list things in the order they were made, unless a sentence gives its list another order, then have the When act on, or depend on, one that isn't first.
- **Name what the When creates.** Name it in the When ("opens acct:savings"), or give the naming rule in the glossary ("card:<account>-<n>, counted from 1"). When the name doesn't matter, call it `new`: `card:new` is the one card this When added.
- **Use a data table when a thing has several parts.** One row per part, one column per property, under a step that ends in a colon. A single property stays in the sentence. When any cell changes, the table is a change, and its other cells repeat their starting values; only a table with no changed cell says `still`.

```gherkin
Scenario: Move money between accounts
  Given cust:ana holds exactly these accounts:
    | account      | bal      | limit     |
    | acct:savings | bal:$100 | limit:$0  |
    | acct:bills   | bal:$25  | limit:$70 |
  When cust:ana moves amt:$40 from acct:savings to acct:bills
  Then cust:ana holds exactly these accounts:
    | account      | bal     | limit     |
    | acct:savings | bal:$60 | limit:$0  |
    | acct:bills   | bal:$65 | limit:$70 |
```

**Then try to fool it.** List the wrong systems someone could plausibly build: the When does nothing, does half its work, acts on the wrong one, acts on all of them, loses what was beside it, replaces where it should add. For each, point to the Then that fails. If none does, add a value or a line. Keep this list out of the scenario.

**Then stop.** Take out every thing, row and line that catches no wrong system the others miss. One neighbour on each side and one bystander of the same kind are usually enough, and a scenario about one property often needs only three lines.

## Placement

- **Outside a `.feature` file, use a fenced `gherkin` block.** Put it under the prose that says why the work matters, as in a todo's request, a PR body or a spec page.
- **Name each `.feature` file after its capability in kebab-case.** `account-withdrawal.feature`.
- **Group `.feature` files in folders by domain area.** Never by sprint or ticket.
- **Keep ticket ids out of titles and descriptions.** Put one in a tag only where the repo's convention asks for it.

## From scenario to test

- **Set up exactly the Givens, and assert them** before the When. A Given that isn't true makes the rest meaningless.
- **Assert that each change is false** before the When.
- **Do the When once,** the way its actor does it.
- **Assert every Then in full,** reading it where the glossary says it is seen.
- **Watch it fail for the right reason:** with the When doing nothing, the test fails on a Then, not on a missing import or a broken setup.
- **Send gaps back to the scenario.** If the test needs a value or a meaning the scenario and glossary don't give, fix them with the owner; don't settle it in the test.

## Self-check

- Could someone write the test from the glossary and this scenario alone?
- Is every Then either false before the When, or a `still` line that repeats a Given?
- Would the scenario fail if the When did nothing, did half, or hit the wrong target?
- Does every Given and Then use a sentence from the glossary?

- Does each property sit on the thing that owns it?
- Does each Feature's description list its thing's parts?
- Does any Then describe behaviour the owner has not decided?
- Does every noun and value carry a type prefix?
- Could any name refer to two different things?
- Does any action appear under two different verbs?
- Does the glossary list every prefix and every verb a reader could misread?
- Does every When name an actor, one verb and a named target?
- Does any step contain a pronoun?
- Does any line say "should", "properly", "gracefully" or "fast" without an observable outcome behind it?

---
name: requirements
description: Load before writing or reviewing requirements, acceptance criteria, user stories, a todo's request, a PR's test plan, or any .feature file. Write them as Gherkin-style requirements (Given/When/Then), following the house standards here on naming, ownership, actions, undecided behaviour and file layout. Also load when a requirement reads as a wish ("should be fast", "handle errors gracefully") rather than something a person could confirm.
---

# Requirements

Write requirements as Gherkin-style scenarios. Every `Then` must be an outcome that someone who has never seen the code can check by using the system. The rules below go beyond common Gherkin practice; follow each one.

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

## Steps

- **Name the actor, the verb and the target in every When.** "When cust:ana withdraws amt:$40 from acct:savings", not "When a withdrawal is made".
- **Give each When exactly one action.** "When cust:ana opens acct:savings with limit:$200" is two actions and belongs in two scenarios.
- **Never use a pronoun in a step.** "Then acct:savings has bal:$60", not "Then it shows $60".
- **Title each scenario with the action under test.** "Withdraw more than the balance", not "Withdrawal is declined".

## Placement

- **Outside a `.feature` file, use a fenced `gherkin` block.** Put it under the prose that says why the work matters, as in a todo's request, a PR body or a spec page.
- **Name each `.feature` file after its capability in kebab-case.** `account-withdrawal.feature`.
- **Group `.feature` files in folders by domain area.** Never by sprint or ticket.
- **Keep ticket ids out of titles and descriptions.** Put one in a tag only where the repo's convention asks for it.

## Self-check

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

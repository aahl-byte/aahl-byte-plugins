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
- **Create a thing from its name alone.** "When cust:ana opens acct:savings", then "Then acct:savings has [bal:$0]".
- **Attach each property in a scenario of its own.** Setting acct:savings's overdraft limit is one scenario; adding card:debit-1 to it is another.
- **State ownership in Givens as present fact.** "Given cust:ana has [acct:savings]", not "Given cust:ana opened acct:savings".
- **Give a shared resource its own scenario.** A joint account of cust:ana and cust:ben gets a scenario apart from a single-holder account.

## Undecided behaviour

- **Ask the owner instead of guessing a `Then`.** If nobody has decided what happens when both holders of a joint account withdraw at the same moment and together exceed the balance, ask; do not write that scenario.

## Nouns

- **Prefix every noun with its type**, unquoted: `cust:ana`, `acct:savings`, `card:debit-1`, `path:/exports/statement.csv`.
- **Prefix values too.** `amt:$40`, `bal:$60` and `limit:$200` are different kinds of thing even though all three are dollars.
- **Name a literal command as a noun.** `cmd:export --month 11`.
- **Give each thing a unique name, whatever its prefix.** `acct:savings` beside `prod:savings` sounds like one thing when spoken; rename one.
- **Never use one word as both a type and a verb.** With `transfer:` as a type, the action is "sends", not "transfers".

## Verbs

- **Leave verbs unprefixed.** The target's prefix already gives the verb its domain: "closes acct:savings", not "acct:closes acct:savings".
- **Use one verb for each action.** Once "close" is chosen, never write "remove" or "delete" for that action.
- **Use each verb for one action per kind of thing.** "Close" on an account always means the same action.
- **Share a verb wherever the test is the same.** Every "has" reads saved state the same way, whatever the thing is. Choose another verb only when the test itself has to work differently.

## Modes

Write each step that states something as `thing verb{mode} [list]`, such as "cust:ana has{only} [acct:savings, acct:bills]". The verb says where the test looks, and the mode says how strictly it compares. A project then needs one check per verb and one per mode, and every scenario reuses them.

**Pick the verb by where the outcome is read:**

| Verb | Reads |
|---|---|
| `has` | what is saved |
| `shows` | the screen |
| `sounds` | what is playing |
| `receives` | what an outside service was sent |

Use `sounds` and `receives` only in a project that has sound or calls outside services.

**Pick the mode by what would count as wrong:**

| Mode | Passes when |
|---|---|
| no mode | these are there, and others may be too |
| `{only}` | these are there and no others of the same kinds, in any order |
| `{ordered}` | exactly these are there, in this order |
| `{none}` | none of these are there |
| `{byte-for-byte}` | the file is unchanged |

- **Put every value in the brackets**, even a single one: "acct:savings has [bal:$60]". Curly braces hold only a mode, and a colon only joins a type to a name.
- **Move strictness out of the sentence and into a mode.** "has exactly these" becomes `has{only}` or `has{ordered}`. A detail that needs a check of its own, such as ", unchanged to the last byte", becomes a mode every scenario can use, or is left out.
- **Add a mode to the project's glossary when several scenarios need a comparison these don't make.** Define it as a measurement: "{quickly}: these are there within 2 s".

## The glossary

- **Put a glossary at the top of the requirements.** Every feature relies on it. For a folder of `.feature` files, that is the `legend` in `board.yaml`.
- **List every prefix in it with what it names.** "acct: a bank account".
- **List every verb in it.** "closes: an account stops taking transactions but keeps its history". For a verb that states something, say where the test reads it: "has: read what is saved".
- **List every mode the project uses in it,** the standard ones included, with what passes. In `board.yaml`, that is `modes`.
- **Say what a test starts with.** "Every test starts empty. A thing a step names but no Given describes is made with ordinary contents."
- **Give every measured prefix its tolerance.** "len: how long something lasts, equal within 0.1 s". A limit such as "fast" becomes a number: "within 2 s".

## Steps

- **Name the actor, the verb and the target in every When.** "When cust:ana withdraws amt:$40 from acct:savings", not "When a withdrawal is made".
- **Give each When exactly one action.** "When cust:ana opens acct:savings with limit:$200" is two actions and belongs in two scenarios.
- **Never use a pronoun in a step.** "Then acct:savings has [bal:$60]", not "Then it shows $60".
- **Title each scenario with the action under test.** "Withdraw more than the balance", not "Withdrawal is declined".

## Start, change and what stays

- **Start from nothing.** Every test begins empty and holds only what its Givens make, so a Given says plain `has`: "Given cust:ana has [acct:savings]". `{only}` and `{none}` add nothing in a Given. Use `{ordered}` there when the starting order matters. Join several Givens with And.
- **Put the whole starting state in the Givens.** Give the starting value of everything a Then checks, and name anything else that has to be there.
- **Open a page before a Then reads it.** A Given or the When opens it: "Given cust:ana opens page:transfer", then "Then page:transfer shows [msg:"Not enough money"]".
- **Repeat a Given as a Then to say it didn't change.** "Given acct:savings has [bal:$100]", then "Then acct:savings has [bal:$100]". The words stay the same, so the same check reads both. Add a mode to the Then when an extra or a new order would be wrong.
- **Include a change in every scenario.** A change is false before the When. If every Then repeats a Given, a system that ignores the When passes. For a refusal, the change is what the actor is told: "Then page:transfer shows [msg:"Not enough money"]", and then "And acct:savings has [bal:$100]".
- **Spell out a state the Givens only imply.** If the Givens together make a Then true already, that Then isn't a change, so give the state its own Given.
- **Give complete values.** Write the whole list, the exact count or the final amount. "Then list:queue shows{ordered} [job:b, job:c]", not "Then job:a is gone" or "Then list:queue is one shorter".
- **Choose values that expose a wrong result.** Put something before and after the thing that changes, give every amount a different value, and never expect a value that is also a default, a starting value or the result of a likely mistake.
- **Say which came first, and act on another one.** A system that always picks the first thing passes when the first is also the right one. State in the glossary that Givens list things in the order they were made, unless a sentence gives its list another order, then have the When act on, or depend on, one that isn't first.
- **Name what the When creates.** Name it in the When ("opens acct:savings"), or give the naming rule in the glossary ("card:<account>-<n>, counted from 1"). When the name doesn't matter, call it `new`: `card:new` is the one card this When added.
- **Use a data table when a thing has several parts.** One row per part, one column per property, under a step that ends in a colon. A single property stays in the sentence. Only the columns shown are checked, so leave out a column no wrong system would get wrong.

```gherkin
Scenario: Move money between accounts
  Given cust:ana has accounts:
    | account      | bal      | limit     |
    | acct:savings | bal:$100 | limit:$0  |
    | acct:bills   | bal:$25  | limit:$70 |
  When cust:ana moves amt:$40 from acct:savings to acct:bills
  Then cust:ana has{only} accounts:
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
- **Write one check per verb and one per mode,** and let each step pick its pair. A step that needs code of its own goes back to be reworded.
- **Do the When once,** the way its actor does it.
- **Assert every Then in full,** reading it where the glossary says it is seen.
- **Watch it fail for the right reason:** with the When doing nothing, the test fails on a Then, not on a missing import or a broken setup.
- **Send gaps back to the scenario.** If the test needs a value or a meaning the scenario and glossary don't give, fix them with the owner; don't settle it in the test.

## Self-check

- Could someone write the test from the glossary and this scenario alone?
- Is every Then either false before the When, or a repeat of a Given?
- Does every scenario have at least one Then that is false before the When?
- Would the scenario fail if the When did nothing, did half, or hit the wrong target?
- Does every step that states something read as `thing verb{mode} [list]`, with its verb and mode in the glossary?
- Does a Given or the When open every page a Then reads?
- Would any step need a check that no other step uses?
- Is any word both a type and a verb?
- Does each property sit on the thing that owns it?
- Does each Feature's description list its thing's parts?
- Does any Then describe behaviour the owner has not decided?
- Does every noun and value carry a type prefix?
- Could any name refer to two different things?
- Does any action appear under two different verbs?
- Does the glossary list every prefix, verb and mode?
- Does every When name an actor, one verb and a named target?
- Does any step contain a pronoun?
- Does any line say "should", "properly", "gracefully" or "fast" without an observable outcome behind it?

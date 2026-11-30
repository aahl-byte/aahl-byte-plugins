# A mistake that becomes a door and a flag

This walkthrough is illustrative. It extends the worked example in the door-model design, where an
agent building inspection-app's review screen wrote a raw `<input>` for a note.

The app already has a component for that job, `NoteComposer`, which sends a note when you press
Enter and saves it by itself. An agent that doesn't know `NoteComposer` exists builds a second note
field from a raw `<input>`, and the app ends up with two versions that behave differently.

```mermaid
flowchart LR
  A["agent writes a raw input<br/>for a note"] --> B["observe records the same<br/>miss on a second screen"]
  B --> C["NoteComposer marks<br/>what it renders"]
  C --> D["the input flag lists NoteComposer<br/>and asks a question"]
  D --> E["the next agent finds<br/>NoteComposer"]
```

**Two terms.** A *door* is the one approved way to do a job, here `NoteComposer`. Each door marks
what it renders, so a check can tell the door's output from a hand-built copy. A *flag* watches a raw
element such as `<input>`. When unmarked code uses that element, the flag lists every door that uses
it and asks questions that point the agent to the right one.

**Where the fix goes.** The strongest fix works here, because the app's structure already holds the
answer. A lint rule banning `<input>` would be wrong: search boxes and filters use inputs through
other doors. The agent needs to find `NoteComposer`, so the fix makes it findable.

**The change.** `NoteComposer` marks its output, and the `<input>` flag lists it with the question
"Does this value save on its own, or with other fields?" A note answers "on its own", which leads to
`NoteComposer`.

**The proof.** `groundwork doors check` runs on the screen with the raw `<input>`. The flag fires and
lists `NoteComposer`, and `NoteComposer`'s own file passes.

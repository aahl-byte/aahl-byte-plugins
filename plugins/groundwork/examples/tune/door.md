# Tune: a mistake that becomes a door and a flag

The class sits on the **architecture** rung: a sanctioned component already does the job, so the
fix is to make the agent find it, not to forbid the raw element everywhere.

```mermaid
flowchart LR
  obs["observations<br/>raw &lt;input&gt; for a note,<br/>rebuilt twice"] --> cls["class: note input<br/>rebuilt outside its door"]
  cls --> ladder{"highest rung<br/>that stops it?"}
  ladder -->|"architecture: yes,<br/>NoteComposer exists"| door["door NoteComposer signs its output<br/>flag on &lt;input&gt; lists its authorities"]
  door --> proof["proof: unsigned &lt;input&gt; fires the flag,<br/>NoteComposer passes"]
```

1. **Observe.** Review findings and cleanup reports show a note field rebuilt from a raw `<input>` on
   two screens, each saving on Enter.
2. **Classify.** One cause: the agent didn't know `NoteComposer` exists.
3. **Choose a rung.** Architecture: `NoteComposer` is the door. A lint rule banning `<input>` would be
   wrong, because search boxes and filters use raw inputs legitimately through other doors.
4. **Build.** `NoteComposer` signs its output, and the `<input>` flag names it as an authority with a
   probing question: "Does this value save on its own, or with other fields?"
5. **Prove.** `groundwork doors check` on the two real screens fires the flag and lists `NoteComposer`.
   The door's own file passes.

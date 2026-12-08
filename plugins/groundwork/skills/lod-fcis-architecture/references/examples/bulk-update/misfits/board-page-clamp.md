# The Board clamps its page during render

- **Code:** `useBoardTasks` sets the page while rendering, to pull a remembered page back from past the end.
- **Breaks:** a shell may not work out a value and write it back. The clamp is a rule.
- **Why the obvious move fails:** `decideShownPage` needs the total, and only the query that uses the page returns the total.
- **Fits after:** the list endpoint returns the clamped page with the rows, so the server decides and the shell only shows.

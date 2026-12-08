# The Board pulls its page back during render

- **Code:** `lib/tasks/board/use-board-tasks.ts`, where `useBoardTasks` sets the page while rendering.
- **Breaks:** "a remembered page past the end shows the last page with tasks" is a rule, so it belongs in a core `decideShownPage`, which would use the kit's `clampPage` arithmetic. Instead the shell works the page out and writes it back.
- **Why the obvious move fails:** `decideShownPage` needs the total, and only the query that uses the page returns the total.
- **Fits after:** the list endpoint returns the total with every page, including a page past the end. Then `decideShownPage(remembered, total)` runs before the next query, and the shell only shows its result.

// groundwork timeline reporter for Playwright: every test and every step (hooks, fixtures, actions,
// expects) as a span in $GROUNDWORK_TIMELINE. Installed by groundwork install into .groundwork/timing/.
import fs from "node:fs";
import path from "node:path";

export default class GroundworkTimeline {
  constructor() {
    this.file = process.env.GROUNDWORK_TIMELINE;
    this.lines = [];
  }

  printsToStdio() {
    return false;
  }

  onTestEnd(test, result) {
    if (!this.file) return;
    const id = `${test.id}#${result.retry}`;
    const start = result.startTime.getTime();
    const worker = `w${result.workerIndex}`;
    const project = test.parent.project()?.name;
    this.lines.push({
      name: test.titlePath().slice(3).join(" > "),
      cat: "test",
      start,
      end: start + result.duration,
      id,
      worker,
      slot: result.parallelIndex,
      ...(project ? { project } : {}),
      file: path.relative(process.cwd(), test.location.file),
      status: result.status,
      attrs: { retry: result.retry, timeoutMs: test.timeout, line: test.location.line },
    });
    let n = 0;
    const walk = (steps, parent) => {
      for (const s of steps) {
        const sid = `${id}/${n++}`;
        const sStart = s.startTime.getTime();
        this.lines.push({ name: s.title, cat: "step", kind: s.category, start: sStart, end: sStart + s.duration, id: sid, parent, worker });
        walk(s.steps, sid);
      }
    };
    walk(result.steps, id);
  }

  onEnd() {
    if (!this.file || !this.lines.length) return;
    fs.appendFileSync(this.file, this.lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  }
}

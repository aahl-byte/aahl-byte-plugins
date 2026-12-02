// groundwork timeline reporter for Vitest: each test module with its setup phases, and each test,
// as spans in $GROUNDWORK_TIMELINE. Installed by groundwork install into .groundwork/timing/.
import fs from "node:fs";
import path from "node:path";

const SLOW_IMPORTS = 5;

export default class GroundworkTimeline {
  constructor() {
    this.file = process.env.GROUNDWORK_TIMELINE;
    this.lines = [];
    this.started = new Map();
  }

  onTestModuleStart(mod) {
    this.started.set(mod.id, Date.now());
  }

  onTestModuleEnd(mod) {
    if (!this.file) return;
    const d = mod.diagnostic();
    const end = Date.now();
    const file = path.relative(process.cwd(), mod.moduleId);
    const id = `m:${mod.id}`;
    const slowImports = Object.entries(d.importDurations ?? {})
      .map(([name, t]) => [name, t.totalTime ?? t.selfTime ?? 0])
      .sort((a, b) => b[1] - a[1])
      .slice(0, SLOW_IMPORTS);
    this.lines.push({
      name: file,
      cat: "module",
      start: this.started.get(mod.id) ?? end - d.duration,
      end,
      id,
      project: mod.project.name || undefined,
      file,
      attrs: {
        environmentSetupMs: Math.round(d.environmentSetupDuration),
        prepareMs: Math.round(d.prepareDuration),
        collectMs: Math.round(d.collectDuration),
        setupMs: Math.round(d.setupDuration),
        testsMs: Math.round(d.duration),
        ...Object.fromEntries(slowImports.map(([name, ms], i) => [`import${i + 1}`, `${Math.round(ms)}ms ${path.relative(process.cwd(), name)}`])),
      },
    });
    for (const t of mod.children.allTests()) {
      const td = t.diagnostic();
      if (!td) continue;
      this.lines.push({
        name: t.fullName,
        cat: "test",
        start: Math.round(td.startTime),
        end: Math.round(td.startTime + td.duration),
        id: `t:${t.id}`,
        parent: id,
        file,
        status: t.result().state,
        // The line needs Vitest's includeTaskLocation; a test without it is matched by its title.
        ...(t.location ? { attrs: { line: t.location.line } } : {}),
      });
    }
  }

  onTestRunEnd() {
    if (!this.file || !this.lines.length) return;
    fs.appendFileSync(this.file, this.lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  }
}

// groundwork timeline reporter for Jest: each test file with its environment, setup, collect and test
// phases, and each test, as spans in $GROUNDWORK_TIMELINE. Installed by groundwork install into .groundwork/timing/.
import fs from "node:fs";
import path from "node:path";

const RAN = new Set(["passed", "failed"]);

export default class GroundworkTimeline {
  constructor(globalConfig) {
    this.file = process.env.GROUNDWORK_TIMELINE;
    this.root = globalConfig?.rootDir ?? process.cwd();
    this.lines = [];
  }

  onTestFileResult(test, result) {
    if (!this.file) return;
    const file = path.relative(this.root, result.testFilePath);
    const project = result.displayName?.name || test?.context?.config?.displayName?.name || undefined;
    const id = `m:${project ?? ""}:${file}`;
    const timed = result.testResults.filter((t) => typeof t.startAt === "number");
    const p = result.perfStats;
    // A file that failed before it ran reports zeroed perfStats; its tests still carry their own times.
    if (p?.end) this.lines.push(moduleSpan(file, id, project, p, timed));
    timed.forEach((t, i) => {
      this.lines.push({
        name: t.fullName,
        cat: "test",
        start: t.startAt,
        end: t.startAt + (t.duration ?? 0),
        id: `${id}/${i}`,
        parent: id,
        ...(project ? { project } : {}),
        file,
        status: RAN.has(t.status) ? t.status : "skipped",
        // The line needs Jest's --testLocationInResults; a test without it is matched by its title.
        ...(t.invocations > 1 || t.location ? { attrs: { ...(t.invocations > 1 ? { invocations: t.invocations } : {}), ...(t.location ? { line: t.location.line } : {}) } } : {}),
      });
    });
  }

  onRunComplete() {
    if (!this.file || !this.lines.length) return;
    fs.appendFileSync(this.file, this.lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  }
}

/**
 * The file's span from environment load to its end, in phases that tile it: the environment, setup
 * (setupFiles, the test framework and setupFilesAfterEnv), collect (importing the file up to its
 * first test) and tests.
 */
function moduleSpan(file, id, project, p, timed) {
  const setupEnd = p.setupAfterEnvEnd || p.setupFilesEnd || p.start;
  const firstTest = timed.length ? Math.min(...timed.map((t) => t.startAt)) : p.end;
  const envStart = p.loadTestEnvironmentStart || p.start;
  return {
    name: file,
    cat: "module",
    start: envStart,
    end: p.end,
    id,
    ...(project ? { project } : {}),
    file,
    attrs: {
      environmentSetupMs: (p.loadTestEnvironmentEnd || envStart) - envStart,
      setupMs: setupEnd - p.start,
      collectMs: Math.max(0, firstTest - setupEnd),
      testsMs: p.end - Math.max(firstTest, setupEnd),
    },
  };
}

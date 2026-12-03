import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import { PLUGIN_ROOT, tmpDir } from "./helpers.mjs";

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function until(check, ms = 8000, what = "the condition") {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out waiting for ${what}`);
}

const pidsIn = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map(Number) : []);

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

const LINGERER = path.join(PLUGIN_ROOT, "test/fixtures/lingerer.mjs");

/** A program that records its pid and its child's pid in `file`, then runs until killed; given a port, it answers HTTP there too. */
const lingerer = (file, port) => [process.execPath, LINGERER, file, ...(port ? [String(port)] : [])];

test("a SIGKILL of the with-app runner's process group stops the app it started, and the app's children", async () => {
  const dir = tmpDir();
  const app = path.join(dir, "app.pids");
  const run = path.join(dir, "run.pids");
  const port = await freePort();
  const plan = { port, start: lingerer(app, port), run: lingerer(run), name: "spec" };
  const runner = spawn(process.execPath, [path.join(PLUGIN_ROOT, "bin/with-app.mjs")], { detached: true, stdio: ["pipe", "ignore", "ignore"] });
  runner.stdin.end(JSON.stringify(plan));
  await until(() => pidsIn(app).length === 2 && pidsIn(run).length === 2, 8000, "the app and the spec to start");

  process.kill(-runner.pid, "SIGKILL");

  await until(() => [...pidsIn(app), ...pidsIn(run)].every((p) => !alive(p)), 8000, "the app and the spec to stop");
});

/** Runs a script that starts a long subprocess through runSpec, then waits; resolves with the script and the subprocess's pids file. */
async function holdingTool(setup = "") {
  const dir = tmpDir();
  const pids = path.join(dir, "tool.pids");
  const [program, ...args] = lingerer(pids);
  const script = path.join(dir, "server.mjs");
  fs.writeFileSync(
    script,
    `import { runSpec } from ${JSON.stringify(path.join(PLUGIN_ROOT, "lib/exec.mjs"))};
     ${setup}
     runSpec({ program: ${JSON.stringify(program)}, args: ${JSON.stringify(args)}, timeoutMs: 600000 });
     process.stdin.resume();`,
  );
  const server = spawn(process.execPath, [script], { detached: true, stdio: ["pipe", "ignore", "inherit"] });
  await until(() => pidsIn(pids).length === 2, 8000, "the tool's subprocess to start");
  return { server, pids };
}

test("a tool's subprocess ends when the process that started it is killed with SIGKILL", async () => {
  const { server, pids } = await holdingTool();
  process.kill(server.pid, "SIGKILL");
  await until(() => pidsIn(pids).every((p) => !alive(p)), 10_000, "the subprocess to stop");
});

for (const end of ["SIGTERM", "SIGINT", "SIGHUP", "stdin"]) {
  test(`a server ends its tools' subprocesses when it gets ${end === "stdin" ? "its stdin closed" : end}`, async () => {
    const { server, pids } = await holdingTool(`import { endWithParent } from ${JSON.stringify(path.join(PLUGIN_ROOT, "lib/reaper.mjs"))}; endWithParent();`);
    const exited = new Promise((r) => server.once("exit", r));
    if (end === "stdin") server.stdin.end();
    else process.kill(server.pid, end);
    await exited;
    await until(() => pidsIn(pids).every((p) => !alive(p)), 3000, "the subprocess to stop");
  });
}

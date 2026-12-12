// Renders a video script to an MP4, with its narration mixed in when given, or to one still
// per beat for checking layout.
//   node render.mjs <script.json> <out.mp4> [--narration <audio-dir>] [--workers 8] [--fps 30]
//   node render.mjs <script.json> --stills <dir>
//
// Every frame is a pure function of time, so the timeline is split across several headless
// browsers. Each writes a frame only when the picture changes, with how long it holds, and
// ffmpeg turns those into constant-rate video.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { attachNarration } from "./narration.mjs";

const PLAYWRIGHT_CACHE = path.join(os.homedir(), ".cache/ms-playwright");
const CHROME = process.env.CHROME ?? fs.readdirSync(PLAYWRIGHT_CACHE)
  .filter((d) => d.startsWith("chromium_headless_shell-")).sort().map((d) =>
    path.join(PLAYWRIGHT_CACHE, d, "chrome-headless-shell-linux64/chrome-headless-shell")).pop();
const PLAYER = path.join(path.dirname(fileURLToPath(import.meta.url)), "player.html");
const WIDTH = 1920, HEIGHT = 1080;

const args = process.argv.slice(2);
const flag = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const scriptPath = args[0];
const stillsDir = flag("--stills", null);
const outPath = stillsDir ? null : args[1];
const narrationDir = flag("--narration", null);
const fps = Number(flag("--fps", 30));
const workers = Number(flag("--workers", Math.max(1, Math.min(8, Math.floor(os.cpus().length / 6)))));
if (!scriptPath || (!outPath && !stillsDir)) {
  console.error("usage: node render.mjs <script.json> <out.mp4> [--narration <audio-dir>] [--workers N] [--fps 30] | node render.mjs <script.json> --stills <dir>");
  process.exit(2);
}

const script = JSON.parse(fs.readFileSync(scriptPath, "utf8"));
if (narrationDir) attachNarration(script, narrationDir, { embed: false });

if (stillsDir) await renderStills(script, stillsDir);
else await renderVideo(script, outPath);

async function renderStills(script, dir) {
  const browser = await openBrowser();
  try {
    const plan = await prepareIn(browser, script);
    fs.mkdirSync(dir, { recursive: true });
    for (const beat of plan.beats) {
      await browser.evaluate(`seek(${Math.min(beat.end - 0.05, beat.start + 1.4)})`);
      fs.writeFileSync(path.join(dir, `${beat.scene}-${String(beat.beat).padStart(2, "0")}.png`), await browser.screenshot());
    }
    console.log(`wrote ${plan.beats.length} stills to ${dir}; running time ${formatTime(plan.duration)}`);
  } finally {
    browser.close();
  }
}

async function renderVideo(script, out) {
  const work = fs.mkdtempSync(path.join(path.dirname(path.resolve(out)), ".render-"));
  try {
    const started = Date.now();
    const first = await openBrowser();
    const plan = await prepareIn(first, script);
    first.close();
    const frames = Math.ceil(plan.duration * fps);
    const per = Math.ceil(frames / workers);
    const ranges = Array.from({ length: workers }, (_, k) => [k * per, Math.min(frames, (k + 1) * per)]).filter(([a, b]) => b > a);
    console.log(`${formatTime(plan.duration)} of video, ${frames} frames across ${ranges.length} workers`);
    const parts = await Promise.all(ranges.map(([a, b], k) => renderRange(script, a, b, path.join(work, `part-${k}`))));
    const list = path.join(work, "parts.txt");
    fs.writeFileSync(list, parts.map((p) => `file '${p}'`).join("\n"));
    const silent = path.join(work, "video.mp4");
    await run("ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", silent]);
    if (narrationDir) {
      const audio = await mixNarration(plan, work);
      await run("ffmpeg", ["-y", "-loglevel", "error", "-i", silent, "-i", audio, "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", out]);
    } else {
      await run("ffmpeg", ["-y", "-loglevel", "error", "-i", silent, "-c", "copy", "-movflags", "+faststart", out]);
    }
    console.log(`wrote ${out}: ${formatTime(plan.duration)} in ${Math.round((Date.now() - started) / 1000)}s`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

// Draws frames [from, to) and encodes them as one segment. A frame is captured only when
// the picture can have changed; a still stretch becomes one image with a long duration.
async function renderRange(script, from, to, dir) {
  fs.mkdirSync(dir);
  const browser = await openBrowser();
  try {
    await prepareIn(browser, script);
    const entries = [];
    let lastStill = null;
    for (let i = from; i < to; i++) {
      const state = await browser.evaluate(`seek(${i / fps})`);
      if (!state.animating && state.still === lastStill && entries.length) {
        entries.at(-1).frames++;
        continue;
      }
      const file = path.join(dir, `${String(i).padStart(6, "0")}.png`);
      fs.writeFileSync(file, await browser.screenshot());
      entries.push({ file, frames: 1 });
      lastStill = state.animating ? null : state.still;
    }
    const list = path.join(dir, "frames.txt");
    const lines = entries.flatMap((e) => [`file '${e.file}'`, `duration ${(e.frames / fps).toFixed(6)}`]);
    lines.push(`file '${entries.at(-1).file}'`);
    fs.writeFileSync(list, lines.join("\n"));
    const segment = path.join(dir, "segment.mp4");
    await run("ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", list,
      "-vf", `fps=${fps},tpad=stop_mode=clone:stop=${fps}`, "-frames:v", String(to - from),
      "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-tune", "animation", "-pix_fmt", "yuv420p", segment]);
    return segment;
  } finally {
    browser.close();
  }
}

// Places every clip at its beat's start on one track, the length of the video.
async function mixNarration(plan, work) {
  const clips = plan.beats.filter((b) => b.audioFile);
  const inputs = clips.flatMap((b) => ["-i", b.audioFile]);
  const delays = clips.map((b, i) => `[${i}:a]adelay=${Math.round(b.start * 1000)}:all=1[a${i}]`);
  const mix = `${clips.map((_, i) => `[a${i}]`).join("")}amix=inputs=${clips.length}:normalize=0:dropout_transition=0,apad=whole_dur=${plan.duration.toFixed(3)}[out]`;
  const script = path.join(work, "mix.txt");
  fs.writeFileSync(script, [...delays, mix].join(";\n"));
  const out = path.join(work, "narration.wav");
  await run("ffmpeg", ["-y", "-loglevel", "error", ...inputs, "-filter_complex_script", script, "-map", "[out]", "-ac", "1", "-ar", "44100", out]);
  return out;
}

async function prepareIn(browser, script) {
  const plan = await browser.evaluate(`prepare(${JSON.stringify(script)})`);
  if (!plan.ok) {
    console.error("script problems:\n  " + plan.problems.join("\n  "));
    process.exit(1);
  }
  return plan;
}

function run(cmd, argv) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, argv, { stdio: ["ignore", "inherit", "inherit"] });
    p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}`))));
  });
}

function formatTime(seconds) {
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

async function openBrowser() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "render-profile-"));
  const proc = spawn(CHROME, [
    "--no-sandbox", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1",
    `--user-data-dir=${profile}`, "--remote-debugging-port=0", `--window-size=${WIDTH},${HEIGHT}`, "about:blank",
  ], { stdio: "ignore" });
  const portFile = path.join(profile, "DevToolsActivePort");
  let targets;
  for (let i = 0; i < 900 && !targets; i++) {
    try {
      const port = fs.readFileSync(portFile, "utf8").split("\n")[0];
      targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  if (!targets) { proc.kill(); throw new Error("headless Chromium did not start within 90 s"); }
  const ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
  await new Promise((resolve) => ws.addEventListener("open", resolve));
  let nextId = 0;
  const pending = new Map();
  const listeners = new Set();
  ws.addEventListener("message", (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    if (msg.method) for (const l of listeners) l(msg);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, (msg) => (msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result)));
    ws.send(JSON.stringify({ id, method, params }));
  });

  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: false });
  const loaded = new Promise((resolve) => listeners.add((msg) => { if (msg.method === "Page.loadEventFired") resolve(); }));
  await send("Page.navigate", { url: pathToFileURL(PLAYER).href });
  await loaded;
  await send("Runtime.evaluate", { expression: "document.fonts.ready", awaitPromise: true });

  return {
    async evaluate(expression) {
      const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    },
    async screenshot() {
      const r = await send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true, clip: { x: 0, y: 0, width: WIDTH, height: HEIGHT, scale: 1 } });
      return Buffer.from(r.data, "base64");
    },
    close() {
      proc.once("exit", () => fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 }));
      ws.close();
      proc.kill();
    },
  };
}

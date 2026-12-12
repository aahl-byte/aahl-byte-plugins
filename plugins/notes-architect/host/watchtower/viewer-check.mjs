#!/usr/bin/env node
// Opens a page the way the user sees it, inside the local Watchtower file viewer, and reports
// on every frame: the page heading, sidebar and video link counts, raw [[wikilinks]] left
// unrendered, the video player's clock, and every console error.
//
//   node viewer-check.mjs <url> [--click "<sidebar link text>"] [--play] [--shot out.png] [--wait ms]
//
// <url> is the viewer on its local port, e.g. http://127.0.0.1:<port>/file?path=<url-encoded path>;
// an address behind a sign-in proxy needs a signed-in browser. Find the port with
// `ss -ltnp | grep <watchtower server pid>`.
// --click follows the first sidebar link with exactly that text (docsify notes).
// --play presses play in any frame holding the video player, then reads its clock twice.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); return i < 0 ? undefined : args.splice(i, 2)[1]; };
const play = args.includes("--play") && args.splice(args.indexOf("--play"), 1);
const click = flag("--click");
const shot = flag("--shot");
const waitMs = Number(flag("--wait") ?? 10000);
const url = args[0];
if (!url) { console.error("usage: node viewer-check.mjs <url> [--click text] [--play] [--shot out.png] [--wait ms]"); process.exit(1); }

const chrome = process.env.CHROME ?? fs.readdirSync(path.join(os.homedir(), ".cache/ms-playwright"))
  .filter((d) => d.startsWith("chromium_headless_shell-")).sort().map((d) =>
    path.join(os.homedir(), ".cache/ms-playwright", d, "chrome-headless-shell-linux64/chrome-headless-shell")).pop();
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "viewer-check-"));
const proc = spawn(chrome, [
  "--headless=new", "--no-sandbox", "--disable-gpu", `--user-data-dir=${profile}`, "--remote-debugging-port=0",
  "--disable-features=IsolateOrigins,site-per-process", "--disable-site-isolation-trials",
  "--autoplay-policy=no-user-gesture-required", "--window-size=1400,1000", "about:blank",
], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let port;
for (let i = 0; i < 900 && !port; i++) {
  try { port = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]; } catch { await sleep(100); }
}
if (!port) { proc.kill(); throw new Error("headless Chromium did not start within 90 s"); }
const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r));

let id = 0;
const pending = new Map();
const contexts = [];
const errors = [];
ws.addEventListener("message", (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  if (msg.method === "Runtime.executionContextCreated") contexts.push(msg.params.context);
  if (msg.method === "Runtime.exceptionThrown")
    errors.push(`exception: ${msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text}`.slice(0, 300));
  if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error")
    errors.push(`console.error: ${msg.params.args.map((a) => a.value ?? a.description).join(" ")}`.slice(0, 300));
});
const send = (method, params = {}) => new Promise((r) => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
const inEveryFrame = async (expression) => {
  const values = [];
  for (const ctx of contexts) {
    const r = await send("Runtime.evaluate", { expression, contextId: ctx.id, returnByValue: true });
    if (r.result?.result?.value != null) values.push(r.result.result.value);
  }
  return values;
};

await send("Runtime.enable");
await send("Page.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1400, height: 1000, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url });
await sleep(waitMs);

if (click) {
  const clicked = await inEveryFrame(`(() => { const a = [...document.querySelectorAll('.sidebar-nav a')]
    .find((x) => x.textContent.trim() === ${JSON.stringify(click)}); if (!a) return null; a.click(); return a.getAttribute('href'); })()`);
  console.log(`clicked: ${clicked.join(", ") || "no sidebar link with that text"}`);
  await sleep(4000);
}

const PLAYER_CLOCK = `(() => { const k = document.getElementById('clock'); return k ? k.textContent : null; })()`;
if (play) {
  await inEveryFrame(`(() => { const b = document.getElementById('playPause'); if (b) b.click(); return b ? 1 : null; })()`);
  await sleep(3000);
  const first = await inEveryFrame(PLAYER_CLOCK);
  await sleep(3000);
  const second = await inEveryFrame(PLAYER_CLOCK);
  console.log(first.length ? `player clock: ${first[0]} then ${second[0]}${first[0] === second[0] ? "  (NOT ADVANCING)" : ""}` : "no video player found");
}

const pages = await inEveryFrame(`(() => {
  const h = document.querySelector('.markdown-section h1');
  const section = document.querySelector('.markdown-section');
  if (!h) return null;
  return JSON.stringify({
    heading: h ? h.textContent.trim() : null,
    sidebarLinks: document.querySelectorAll('.sidebar-nav a').length,
    videoLinks: [...document.querySelectorAll('.markdown-section a')].filter((a) => /video(-narrated)?\\.(html|mp4)/.test(decodeURIComponent(a.href))).length,
    rawWikilinks: section ? (section.innerHTML.match(/\\[\\[/g) || []).length : 0,
  });
})()`);
for (const p of pages) console.log(p);
if (shot) {
  const r = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(shot, Buffer.from(r.result.data, "base64"));
  console.log(`screenshot: ${shot}`);
}
console.log(errors.join("\n") || "no console errors");
ws.close();
const exited = new Promise((r) => proc.once("exit", r));
proc.kill();
await exited;
fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

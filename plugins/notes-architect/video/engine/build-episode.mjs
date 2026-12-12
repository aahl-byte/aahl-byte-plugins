// Writes one self-contained HTML video: the player with the script embedded, playing itself.
//   node build-episode.mjs <script.json> <out.html> [--narration <audio-dir>]
// With --narration, each beat carries its clip from narrate.py and lasts as long as it.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { attachNarration } from "./narration.mjs";

const [scriptPath, outPath, flag, audioDir] = process.argv.slice(2);
if (!scriptPath || !outPath) {
  console.error("usage: node build-episode.mjs <script.json> <out.html>");
  process.exit(2);
}
const player = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "player.html"), "utf8");
const script = JSON.parse(fs.readFileSync(scriptPath, "utf8"));
if (flag === "--narration") attachNarration(script, audioDir);
for (const scene of script.scenes) for (const beat of scene.beats) delete beat.audioFile;
const embedded = JSON.stringify(script).replace(/<\//g, "<\\/").replace(/[\u2028\u2029]/g, (c) => "\\u" + c.charCodeAt(0).toString(16));
const title = `<title>${[script.title || "video", script.brand].filter(Boolean).join(" · ").replace(/[<&]/g, "")}</title>`;
const html = player
  .replace(/<title>[^<]*<\/title>/, title)
  .replace("<script>", `<script>window.__EPISODE__ = ${embedded};</script>\n<script>`);
fs.writeFileSync(outPath, html);
console.log(`wrote ${outPath}`);


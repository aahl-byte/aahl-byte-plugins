// Attaches narrate.py's clips to a script: each beat gets its audio and length.
import fs from "node:fs";
import path from "node:path";

export function attachNarration(script, dir, { embed = true } = {}) {
  const narration = JSON.parse(fs.readFileSync(path.join(dir, "narration.json"), "utf8"));
  for (const scene of script.scenes) {
    scene.beats.forEach((beat, i) => {
      const clip = narration[`${scene.id}/${i + 1}`];
      if (!clip) throw new Error(`no narration for ${scene.id}/${i + 1}: run narrate again`);
      beat.audioSeconds = clip.seconds;
      beat.audioFile = path.join(dir, clip.file);
      if (embed) beat.audio = "data:audio/mpeg;base64," + fs.readFileSync(beat.audioFile).toString("base64");
    });
  }
  return script;
}

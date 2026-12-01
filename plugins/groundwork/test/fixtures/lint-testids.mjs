// Prints file:line for each <button> without a data-testid in the files it is given.
import fs from "node:fs";
let found = 0;
for (const file of process.argv.slice(2)) {
  fs.readFileSync(file, "utf8").split("\n").forEach((text, i) => {
    if (/<button\b/.test(text) && !/data-testid=/.test(text)) {
      console.log(`${file}:${i + 1} button without a data-testid`);
      found++;
    }
  });
}
process.exitCode = found ? 1 : 0;

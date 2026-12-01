// Prints file:line for each jest.mock of a module that is itself among the files it is given.
import fs from "node:fs";
import path from "node:path";
const files = process.argv.slice(2);
const changed = new Set(files.filter((f) => !/\.test\.[jt]sx?$/.test(f)).map((f) => f.replace(/\.[jt]sx?$/, "")));
let found = 0;
for (const file of files.filter((f) => /\.test\.[jt]sx?$/.test(f))) {
  fs.readFileSync(file, "utf8").split("\n").forEach((text, i) => {
    const mocked = /jest\.mock\(\s*["']([^"']+)["']/.exec(text)?.[1];
    if (mocked && changed.has(path.resolve(path.dirname(file), mocked))) {
      console.log(`${file}:${i + 1} mocks ${mocked}, which this change edits`);
      found++;
    }
  });
}
process.exitCode = found ? 1 : 0;

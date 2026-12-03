#!/usr/bin/env node
// Ends the process groups its parent started, once the parent is gone however it went, SIGKILL included: the parent
// writes "+<pgid>" and "-<pgid>" lines on stdin, and when stdin closes each group still listed gets SIGTERM, then
// SIGKILL after a grace period.
const GRACE_MS = 5000;
const groups = new Set();
let pending = "";

const signal = (sig) => {
  for (const g of groups) {
    try {
      process.kill(-g, sig);
    } catch {
      groups.delete(g);
    }
  }
};

process.stdin.on("data", (chunk) => {
  const lines = (pending + chunk).split("\n");
  pending = lines.pop();
  for (const line of lines) {
    const pgid = Number(line.slice(1));
    if (!Number.isInteger(pgid) || pgid <= 1) continue;
    if (line[0] === "+") groups.add(pgid);
    else groups.delete(pgid);
  }
});
process.stdin.on("end", () => {
  signal("SIGTERM");
  if (!groups.size) process.exit(0);
  const poll = setInterval(() => {
    signal(0);
    if (!groups.size) process.exit(0);
  }, 100);
  setTimeout(() => {
    clearInterval(poll);
    signal("SIGKILL");
    process.exit(0);
  }, GRACE_MS);
});

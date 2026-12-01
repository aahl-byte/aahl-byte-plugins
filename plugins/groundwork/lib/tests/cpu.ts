// Samples the machine's CPU while a suite runs, so a profile can tell a CPU-bound run from one that waits.
import fs from "node:fs";
import os from "node:os";
import type { Span } from "./timeline.ts";

const INTERVAL_MS = 500;

/** Busy and total jiffies across every core, from /proc/stat; null where it is unavailable. */
function cpuTimes(): { busy: number; total: number } | null {
  try {
    const line = fs.readFileSync("/proc/stat", "utf8").split("\n")[0];
    const [user, nice, system, idle, iowait, irq, softirq, steal] = line.trim().split(/\s+/).slice(1).map(Number);
    const idleAll = idle + iowait;
    const total = user + nice + system + idleAll + irq + softirq + steal;
    return { busy: total - idleAll, total };
  } catch {
    return null;
  }
}

/** Starts sampling; the returned stop gives one span per interval with the share of all cores that was busy. */
export function sampleCpu(): () => Span[] {
  const samples: Span[] = [];
  let prev = cpuTimes();
  let prevAt = Date.now();
  const timer = setInterval(() => {
    const now = cpuTimes();
    const at = Date.now();
    if (prev && now && now.total > prev.total) {
      const busyPct = Math.round((100 * (now.busy - prev.busy)) / (now.total - prev.total));
      samples.push({ name: "cpu", cat: "sample", start: prevAt, end: at, attrs: { cpuBusyPct: busyPct, load1: os.loadavg()[0], cores: os.cpus().length } });
    }
    prev = now;
    prevAt = at;
  }, INTERVAL_MS);
  return () => {
    clearInterval(timer);
    return samples;
  };
}

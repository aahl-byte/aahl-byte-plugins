// groundwork timeline spans for a repo's own test setup: global setup, servers, builds, leases.
// Installed by groundwork install into .groundwork/timing/. Outside a run of groundwork tests run it does nothing.
import fs from "node:fs";

/** The runner worker this process belongs to, if any. */
function worker() {
  if (process.env.TEST_WORKER_INDEX !== undefined) return `w${process.env.TEST_WORKER_INDEX}`;
  if (process.env.VITEST_POOL_ID !== undefined) return `v${process.env.VITEST_POOL_ID}`;
  if (process.env.JEST_WORKER_ID !== undefined) return `j${process.env.JEST_WORKER_ID}`;
  return undefined;
}

/** Appends one span to the run's timeline. */
export function record(span) {
  const file = process.env.GROUNDWORK_TIMELINE;
  if (!file) return;
  const w = span.worker ?? worker();
  fs.appendFileSync(file, `${JSON.stringify({ cat: "setup", ...span, pid: process.pid, ...(w ? { worker: w } : {}) })}\n`);
}

/** Times `fn`, sync or async, as a setup span named `name`, however it ends. */
export function span(name, fn, attrs) {
  const start = Date.now();
  const done = () => record({ name, start, end: Date.now(), ...(attrs ? { attrs } : {}) });
  let out;
  try {
    out = fn();
  } catch (e) {
    done();
    throw e;
  }
  if (out && typeof out.then === "function") return out.finally(done);
  done();
  return out;
}

/** The request header a test sets so the server's spans name the test that sent the request. */
export const TEST_HEADER = "x-groundwork-test";

/** The header value for a Playwright test: the id its timeline span carries. */
export function testHeaderValue(testInfo) {
  return `${testInfo.testId}#${testInfo.retry}`;
}

/**
 * Times a request the server handles as a server span, naming the test that sent it when the
 * request carries TEST_HEADER. `headers` is a Headers object or a plain record.
 */
export function serverSpan(name, headers, fn, attrs) {
  const test = typeof headers?.get === "function" ? headers.get(TEST_HEADER) : headers?.[TEST_HEADER];
  const start = Date.now();
  const done = () => record({ name, cat: "server", start, end: Date.now(), attrs: { ...attrs, ...(test ? { test } : {}) } });
  let out;
  try {
    out = fn();
  } catch (e) {
    done();
    throw e;
  }
  if (out && typeof out.then === "function") return out.finally(done);
  done();
  return out;
}

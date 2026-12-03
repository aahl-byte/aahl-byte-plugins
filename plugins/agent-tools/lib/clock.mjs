// The session clock a tool result ends with, when the launcher gave the session a start time and a budget.
const MINUTE_MS = 60_000;

/** "Clock: 12 min elapsed of a 30 min budget.", or null when the env sets no budget or no valid start. */
export function clockLine(env, now = Date.now()) {
  const budget = Number(env?.AGENT_TOOLS_BUDGET_MIN);
  const start = Date.parse(env?.AGENT_TOOLS_SESSION_START ?? "");
  if (!(budget > 0) || Number.isNaN(start)) return null;
  const elapsed = Math.max(0, Math.floor((now - start) / MINUTE_MS));
  return `Clock: ${elapsed} min elapsed of a ${budget} min budget.`;
}

/** `text` with the clock line after it; unchanged when there is none. */
export function withClock(text, env, now) {
  const line = clockLine(env, now);
  return line ? `${text}\n\n${line}` : text;
}

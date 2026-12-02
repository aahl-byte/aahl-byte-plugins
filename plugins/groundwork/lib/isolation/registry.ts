// A package registry's config files and the env vars they read, so an install that needs a token says so.
import fs from "node:fs";
import path from "node:path";

/** The package managers' per-repo registry config files. */
export const REGISTRY_CONFIGS = [".npmrc", ".yarnrc", ".yarnrc.yml"];

/** The env vars the repo's registry config interpolates, such as GITHUB_TOKEN from `${GITHUB_TOKEN}`, that `env` lacks. */
export function unsetRegistryVars(dir: string, env: NodeJS.ProcessEnv = process.env): { file: string; name: string }[] {
  const out: { file: string; name: string }[] = [];
  for (const file of REGISTRY_CONFIGS) {
    const abs = path.join(dir, file);
    if (!fs.existsSync(abs)) continue;
    for (const m of fs.readFileSync(abs, "utf8").matchAll(/\$\{(\w+)\}/g)) if (!env[m[1]] && !out.some((o) => o.name === m[1])) out.push({ file, name: m[1] });
  }
  return out;
}

/** Why an install the registry refused failed, in the terms of the fix; null when its output shows no refusal. */
export function registryRefusal(output: string, dir: string, env: NodeJS.ProcessEnv = process.env): string | null {
  if (!/\bE?401\b|\b403\b|Unauthorized|authentication (token|required)|ENEEDAUTH/i.test(output)) return null;
  const unset = unsetRegistryVars(dir, env);
  if (!unset.length) return "the package registry refused the install for lack of credentials; check the token the registry config names";
  const names = unset.map((u) => u.name).join(", ");
  return `the package registry needs a token: ${unset.map((u) => `${u.file} reads \${${u.name}}`).join(", ")}, and ${names} is not set here; set it in this environment, or make commands.install set it, e.g. sh -c "${unset[0].name}=$(gh auth token) npm ci"`;
}

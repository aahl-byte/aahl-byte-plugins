// Finds a sibling plugin's directory, in this repo, a marketplace clone, or the versioned plugin cache.
import fs from "node:fs";
import path from "node:path";

export const PLUGIN_ROOT = path.resolve(import.meta.dirname, "..");

const isPlugin = (dir) => fs.existsSync(path.join(dir, ".claude-plugin", "plugin.json"));

export function pluginDir(name, root = PLUGIN_ROOT) {
  const sibling = path.resolve(root, "..", name);
  if (isPlugin(sibling)) return sibling;
  // The cache keeps <marketplace>/<plugin>/<version>/; take the newest version of the sibling.
  const cached = path.resolve(root, "..", "..", name);
  if (fs.existsSync(cached)) {
    const versions = fs
      .readdirSync(cached)
      .map((v) => path.join(cached, v))
      .filter(isPlugin)
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    if (versions.length) return versions[0];
  }
  throw new Error(`plugin ${name} is not installed next to agent-tools (looked in ${sibling} and ${cached})`);
}

export const PLUGINS_ENV = "AGENT_TOOLS_PLUGINS";

/**
 * The plugin folders a session loads when its launcher names them in AGENT_TOOLS_PLUGINS, a path-list of plugin
 * names beside agent-tools and plugin folders; undefined when the launcher names none.
 */
export function launchPlugins(env = process.env, root = PLUGIN_ROOT) {
  if (env[PLUGINS_ENV] === undefined) return undefined;
  return env[PLUGINS_ENV]
    .split(path.delimiter)
    .filter(Boolean)
    .map((entry) => {
      if (!path.isAbsolute(entry)) return pluginDir(entry, root);
      if (!isPlugin(entry)) throw new Error(`${PLUGINS_ENV} names ${entry}, which holds no .claude-plugin/plugin.json`);
      return entry;
    });
}

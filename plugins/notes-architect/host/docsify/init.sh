#!/usr/bin/env bash
# Usage: init.sh [site-root] [--refresh]
# Scaffolds a self-contained docsify study-notes site at <site-root> (default: notes)
# from the plugin template. No build step — docsify renders the markdown client-side.
# --refresh copies the template's shell files over an existing site's, to pick up template fixes.

set -euo pipefail

REFRESH=false
ARGS=()
for arg in "$@"; do
  if [ "$arg" = "--refresh" ]; then REFRESH=true; else ARGS+=("$arg"); fi
done
SITE_ROOT="${ARGS[0]:-notes}"

# Resolve plugin root: prefer CLAUDE_PLUGIN_ROOT, fall back to relative from this
# script. This script lives at <plugin-root>/host/docsify/init.sh, so the plugin
# root is two directories up from the script's directory.
if [ -n "${CLAUDE_PLUGIN_ROOT:-}" ]; then
  PLUGIN_ROOT="$CLAUDE_PLUGIN_ROOT"
else
  SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
  PLUGIN_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
fi

TEMPLATE_DIR="$PLUGIN_ROOT/host/docsify/template"

if [ ! -d "$TEMPLATE_DIR" ]; then
  echo "Error: template not found at $TEMPLATE_DIR"
  exit 1
fi

if [ "$REFRESH" = false ] && [ -f "$SITE_ROOT/index.html" ]; then
  echo "Error: a site already exists at $SITE_ROOT/ (index.html present)."
  echo "       Add pages to it instead, pass a different site-root, or pass --refresh"
  echo "       to replace its shell files with the template's."
  exit 1
fi

mkdir -p "$SITE_ROOT"
# Copy template contents, including dotfiles like .nojekyll
cp -r "$TEMPLATE_DIR"/. "$SITE_ROOT"/

echo "Ready: $SITE_ROOT/"
echo "  index.html, css/globals.css, wikilink-render.js, footnotes.js, search.md, .nojekyll"
echo ""
echo "Next (host):"
echo "  1. run the docsify build step to generate nav + landing from structure.yaml"
echo "  2. run the host verify step to validate the built site"
echo "  3. preview: cd $SITE_ROOT && python3 -m http.server 8080  (then open the URL)"

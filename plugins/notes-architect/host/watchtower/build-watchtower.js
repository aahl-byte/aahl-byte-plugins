#!/usr/bin/env node
'use strict';

/*
 * build-watchtower.js [site-root]   (default: notes)
 *
 * Writes <site-root>/watchtower.html: the built docsify site as one file that works inside
 * Watchtower's file viewer. The viewer frames HTML in an opaque-origin sandbox with no CORS,
 * so docsify cannot fetch sibling files there; this page embeds every page, the map, the
 * stylesheet and the site's scripts, and answers docsify's fetch and XHR requests from the
 * embedded copies. Re-run after any change to the notes or after the docsify build.
 */

const fs = require('fs');
const path = require('path');
const { readManifest } = require('../../scripts/lib/manifest.js');

const OUTPUT = 'watchtower.html';
const NOT_EMBEDDED = new Set(['CLAUDE.md']);

function scriptSafe(text) {
  return text.replace(/<\/(script|style)/gi, '<\\/$1');
}

function inlineJson(value) {
  return JSON.stringify(value)
    .replace(/<\//g, '<\\/')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function collectEmbeddedFiles(root) {
  const files = {};
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      const rel = path.relative(root, abs).split(path.sep).join('/');
      if (entry.isDirectory()) walk(abs);
      else if ((entry.name.endsWith('.md') && !NOT_EMBEDDED.has(rel)) || rel === '_notes-map.json') {
        files[rel] = fs.readFileSync(abs, 'utf8');
      }
    }
  };
  walk(root);
  return files;
}

function inlineScriptFrom(file) {
  return `<script>\n${scriptSafe(fs.readFileSync(file, 'utf8'))}</script>`;
}

function replaceOnce(html, from, to) {
  if (!html.includes(from)) {
    throw new Error(`index.html no longer contains: ${from}\nRefresh the site's shell with na-host-docsify's init.sh --refresh, then rebuild.`);
  }
  return html.replace(from, () => to);
}

function buildWatchtowerPage(root) {
  const siteRoot = path.resolve(root);
  const manifest = readManifest(path.join(siteRoot, 'structure.yaml'));
  const files = collectEmbeddedFiles(siteRoot);
  const head = [
    `<script>window.__NOTES_FILES__ = ${inlineJson(files)};</script>`,
    inlineScriptFrom(path.join(__dirname, 'embedded-files-shim.js')),
    inlineScriptFrom(path.join(__dirname, 'route-links.js')),
  ].join('\n');

  let html = fs.readFileSync(path.join(siteRoot, 'index.html'), 'utf8');
  html = replaceOnce(html, '</head>', `${head}\n</head>`);
  html = replaceOnce(
    html,
    '<link rel="stylesheet" href="./css/globals.css" />',
    `<style>\n${scriptSafe(fs.readFileSync(path.join(siteRoot, 'css/globals.css'), 'utf8'))}</style>`,
  );
  html = replaceOnce(html, '<script src="./wikilink-render.js"></script>', inlineScriptFrom(path.join(siteRoot, 'wikilink-render.js')));
  html = replaceOnce(html, '<script src="./footnotes.js"></script>', inlineScriptFrom(path.join(siteRoot, 'footnotes.js')));
  html = replaceOnce(html, "name: 'study notes',", `name: ${JSON.stringify(manifest.title || 'study notes')},`);
  // docsify resolves pages against basePath; this page is not index.html, so name its folder.
  html = replaceOnce(html, 'loadSidebar: true,', "basePath: location.href.split('#')[0].replace(/[^/]*$/, ''),\n      loadSidebar: true,");

  const out = path.join(siteRoot, OUTPUT);
  fs.writeFileSync(out, html);
  return { out, embedded: Object.keys(files).length };
}

module.exports = { buildWatchtowerPage, OUTPUT };

if (require.main === module) {
  try {
    const { out, embedded } = buildWatchtowerPage(process.argv[2] || 'notes');
    console.log(`wrote ${out} with ${embedded} embedded files`);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}

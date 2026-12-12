'use strict';
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { buildNav } = require('../../host/docsify/build.js');
const { verifyHost } = require('../../host/docsify/verify-host.js');

const PLUGIN_ROOT = path.resolve(__dirname, '..', '..');           // P
const INIT = path.join(PLUGIN_ROOT, 'host', 'docsify', 'init.sh');

function hostedSite() {
  const root = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hv-')), 'notes');
  fs.mkdirSync(root, { recursive: true });
  fs.cpSync(path.join(__dirname, 'fixtures', 'sample-notes'), root, { recursive: true });
  execFileSync('bash', [INIT, root], { env: { ...process.env, CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT } });
  buildNav(root);
  return root;
}

test('a freshly built docsify site verifies clean', () => {
  const root = hostedSite();
  const { errors } = verifyHost(root);
  assert.deepEqual(errors, []);
});

test('flags a missing _notes-map.json', () => {
  const root = hostedSite();
  fs.rmSync(path.join(root, '_notes-map.json'));
  const { errors } = verifyHost(root);
  assert.ok(errors.some(e => /_notes-map\.json/.test(e)));
});

test('flags a missing wikilink-render.js (wikilinks/search would break)', () => {
  const root = hostedSite();
  fs.rmSync(path.join(root, 'wikilink-render.js'));
  const { errors } = verifyHost(root);
  assert.ok(errors.some(e => /wikilink-render\.js/.test(e)), errors.join('\n'));
});

test('a site scaffolded before footnotes.js is told to refresh its shell', () => {
  const root = hostedSite();
  fs.rmSync(path.join(root, 'footnotes.js'));
  const { errors } = verifyHost(root);
  assert.ok(errors.some(e => /footnotes\.js missing.*--refresh/.test(e)), errors.join('\n'));
});

test('init.sh --refresh replaces an existing site\'s shell files and keeps its pages', () => {
  const root = hostedSite();
  fs.writeFileSync(path.join(root, 'wikilink-render.js'), 'stale');
  fs.rmSync(path.join(root, 'footnotes.js'));
  assert.throws(() => execFileSync('bash', [INIT, root], { stdio: 'pipe' }));
  execFileSync('bash', [INIT, root, '--refresh']);
  assert.notEqual(fs.readFileSync(path.join(root, 'wikilink-render.js'), 'utf8'), 'stale');
  assert.ok(fs.existsSync(path.join(root, 'footnotes.js')));
  assert.ok(fs.existsSync(path.join(root, '_notes-map.json')));
  assert.equal(verifyHost(root).errors.length, 0, verifyHost(root).errors.join('\n'));
});

test('init.sh resolves its template without CLAUDE_PLUGIN_ROOT set', () => {
  const root = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hv-noenv-')), 'notes');
  fs.mkdirSync(root, { recursive: true });
  fs.cpSync(path.join(__dirname, 'fixtures', 'sample-notes'), root, { recursive: true });
  const env = { ...process.env };
  delete env.CLAUDE_PLUGIN_ROOT;
  execFileSync('bash', [INIT, root], { env });
  assert.ok(fs.existsSync(path.join(root, 'index.html')));
  assert.ok(fs.existsSync(path.join(root, 'wikilink-render.js')));
});

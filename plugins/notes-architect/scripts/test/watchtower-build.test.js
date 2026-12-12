const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { buildNav } = require('../../host/docsify/build.js');
const { buildWatchtowerPage } = require('../../host/watchtower/build-watchtower.js');

const INIT = path.join(__dirname, '..', '..', 'host', 'docsify', 'init.sh');

function hostedSite() {
  const root = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wt-')), 'notes');
  fs.mkdirSync(root, { recursive: true });
  fs.cpSync(path.join(__dirname, 'fixtures', 'sample-notes'), root, { recursive: true });
  execFileSync('bash', [INIT, root]);
  buildNav(root);
  return root;
}

function embeddedFiles(html) {
  return JSON.parse(/window\.__NOTES_FILES__ = (.*);<\/script>/.exec(html)[1]);
}

test('embeds every page and the map, and loads no sibling file', () => {
  const root = hostedSite();
  const { out } = buildWatchtowerPage(root);
  const html = fs.readFileSync(out, 'utf8');
  const files = embeddedFiles(html);
  assert.ok(files['global-foundation/the-event-loop.md'].includes('## phases'));
  assert.ok(files['_sidebar.md'] && files['_notes-map.json'] && files['home.md']);
  assert.doesNotMatch(html, /href="\.\/css|src="\.\//);
  assert.match(html, /name: "X internals",/);
  assert.match(html, /basePath: location\.href/);
});

test('a site with an older shell is told to refresh it', () => {
  const root = hostedSite();
  const index = path.join(root, 'index.html');
  fs.writeFileSync(index, fs.readFileSync(index, 'utf8').replace('<script src="./footnotes.js"></script>', ''));
  assert.throws(() => buildWatchtowerPage(root), /init\.sh --refresh/);
});

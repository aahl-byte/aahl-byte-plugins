const test = require('node:test');
const assert = require('node:assert');
const { renderFootnotes } = require('../../host/docsify/template/footnotes.js');

test('numbers references in first-use order and lists definitions under sources', () => {
  const md = 'a claim[^b] and another[^a].\n\n[^a]: first source\n[^b]: second source\n';
  const out = renderFootnotes(md);
  assert.match(out, /a claim<sup class="fn-ref">\[1\]<\/sup> and another<sup class="fn-ref">\[2\]<\/sup>/);
  assert.match(out, /## sources\n\n1\. second source\n2\. first source\n$/);
});

test('leaves fenced code and pages without definitions alone', () => {
  const fenced = '```\nx[^a]\n[^a]: not a definition\n```\ntext[^a]\n\n[^a]: real\n';
  const out = renderFootnotes(fenced);
  assert.ok(out.includes('```\nx[^a]\n[^a]: not a definition\n```'));
  assert.match(out, /text<sup class="fn-ref">\[1\]<\/sup>/);
  assert.equal(renderFootnotes('no notes [^x] here'), 'no notes [^x] here');
});

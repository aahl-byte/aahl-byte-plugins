(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NotesFootnotes = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // docsify's markdown parser has no footnotes: each [^id] reference becomes a numbered
  // superscript, and the definitions are listed under a "sources" heading at the page's end.
  var FENCED_BLOCK = /(^```[\s\S]*?^```)/m;
  var DEFINITION = /^\[\^([^\]]+)\]:[ \t]*(.*)$/gm;
  var REFERENCE = /\[\^([^\]]+)\]/g;

  function isFence(part) { return part.indexOf('```') === 0; }

  function renderFootnotes(md) {
    var parts = String(md).split(FENCED_BLOCK);
    var definitions = {};
    parts = parts.map(function (part) {
      if (isFence(part)) return part;
      return part.replace(DEFINITION, function (_, id, text) {
        definitions[id] = text;
        return '';
      });
    });
    if (!Object.keys(definitions).length) return md;

    var order = [];
    parts = parts.map(function (part) {
      if (isFence(part)) return part;
      return part.replace(REFERENCE, function (ref, id) {
        if (!(id in definitions)) return ref;
        var n = order.indexOf(id);
        if (n < 0) { order.push(id); n = order.length - 1; }
        return '<sup class="fn-ref">[' + (n + 1) + ']</sup>';
      });
    });
    Object.keys(definitions).forEach(function (id) {
      if (order.indexOf(id) < 0) order.push(id);
    });

    var list = order.map(function (id, i) { return (i + 1) + '. ' + definitions[id]; }).join('\n');
    return parts.join('').replace(/\s+$/, '') + '\n\n## sources\n\n' + list + '\n';
  }

  function footnotesPlugin(hook) {
    hook.beforeEach(renderFootnotes);
  }

  return { renderFootnotes: renderFootnotes, footnotesPlugin: footnotesPlugin };
});

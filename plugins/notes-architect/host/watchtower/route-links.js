/* Lets a doc link survive "open in new tab" behind a sign-in proxy whose round trip
   keeps a URL's query but drops its #fragment: a new tab carries the docsify route
   as ?route=/some/page instead.
   - On load: a ?route= with no hash becomes the hash, before docsify boots.
   - On middle-click, modified click or right-click: the link's #/ href is swapped
     for the ?route= form for a moment, so the browser opens that URL. Plain
     left clicks keep the #/ href, so docsify routes in place as usual. */
(function () {
  var ROUTE_PARAM = /([?&])route=([^&#]*)/;
  var RESTORE_AFTER_MS = 1500;

  var carried = ROUTE_PARAM.exec(location.search);
  if (carried && (!location.hash || location.hash === '#' || location.hash === '#/')) {
    location.hash = '#' + decodeURIComponent(carried[2]);
  }

  function pageUrlWithoutRoute() {
    return location.href.split('#')[0]
      .replace(/([?&])route=[^&#]*&?/, '$1')
      .replace(/[?&]$/, '');
  }

  function routedHref(hashHref) {
    var base = pageUrlWithoutRoute();
    return base + (base.indexOf('?') >= 0 ? '&' : '?') + 'route=' + encodeURIComponent(hashHref.slice(1));
  }

  function docLinkFrom(target) {
    var link = target && target.closest ? target.closest('a[href^="#/"]') : null;
    return link || null;
  }

  function swapForNewTab(link) {
    var hashHref = link.getAttribute('href');
    link.setAttribute('href', routedHref(hashHref));
    setTimeout(function () { link.setAttribute('href', hashHref); }, RESTORE_AFTER_MS);
  }

  function opensElsewhere(event) {
    return event.button === 1 || (event.button === 0 && (event.ctrlKey || event.metaKey || event.shiftKey));
  }

  document.addEventListener('mousedown', function (event) {
    var link = docLinkFrom(event.target);
    if (link && opensElsewhere(event)) swapForNewTab(link);
  }, true);

  document.addEventListener('contextmenu', function (event) {
    var link = docLinkFrom(event.target);
    if (link) swapForNewTab(link);
  }, true);
})();

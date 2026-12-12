/* Serves the embedded notes (window.__NOTES_FILES__) to docsify without any
   network request. A fetch() or XMLHttpRequest whose path ends in a known file
   is answered in memory; every other request goes to the network as usual. */
(function () {
  var FILES = window.__NOTES_FILES__;
  var RealXHR = window.XMLHttpRequest;
  var realFetch = window.fetch ? window.fetch.bind(window) : null;

  function embeddedKey(url) {
    var pathname;
    try { pathname = decodeURIComponent(new URL(url, location.href).pathname); }
    catch (e) { return null; }
    var segments = pathname.split('/');
    for (var i = 0; i < segments.length; i++) {
      var key = segments.slice(i).join('/');
      if (Object.prototype.hasOwnProperty.call(FILES, key)) return key;
    }
    return null;
  }

  function contentTypeOf(key) {
    return (/\.json$/.test(key) ? 'application/json' : 'text/markdown') + '; charset=utf-8';
  }

  if (realFetch) {
    window.fetch = function (input, init) {
      var url = typeof input === 'string' ? input : input && input.url;
      var key = url && embeddedKey(url);
      if (!key) return realFetch(input, init);
      return Promise.resolve(new Response(FILES[key], {
        status: 200,
        headers: { 'Content-Type': contentTypeOf(key) },
      }));
    };
  }

  // An XMLHttpRequest stand-in: embedded files complete in memory, anything else
  // is delegated to a real XMLHttpRequest.
  function EmbeddedXHR() {
    this._listeners = {};
    this._real = null;
    this._key = null;
    this.readyState = 0;
    this.status = 0;
    this.statusText = '';
    this.response = '';
    this.responseText = '';
    this.responseURL = '';
    this.withCredentials = false;
    this.onload = this.onerror = this.onloadend = this.onreadystatechange = this.onprogress = null;
  }

  EmbeddedXHR.prototype.open = function (method, url) {
    this._key = embeddedKey(url);
    if (this._key) {
      this.responseURL = String(url);
      this._setReadyState(1);
      return;
    }
    this._real = new RealXHR();
    this._delegateTo(this._real);
    return this._real.open.apply(this._real, arguments);
  };

  EmbeddedXHR.prototype._delegateTo = function (real) {
    var self = this;
    ['load', 'error', 'loadend', 'progress', 'abort', 'timeout', 'readystatechange'].forEach(function (type) {
      real.addEventListener(type, function (event) {
        self.readyState = real.readyState;
        self.status = real.status;
        self.statusText = real.statusText;
        self.responseURL = real.responseURL;
        if (real.readyState === 4) {
          self.response = real.response;
          try { self.responseText = real.responseText; } catch (e) { self.responseText = ''; }
        }
        self._dispatch(type, event);
      });
    });
  };

  EmbeddedXHR.prototype.setRequestHeader = function () {
    if (this._real) this._real.setRequestHeader.apply(this._real, arguments);
  };

  EmbeddedXHR.prototype.getResponseHeader = function (name) {
    if (this._real) return this._real.getResponseHeader(name);
    return /^content-type$/i.test(name) && this._key ? contentTypeOf(this._key) : null;
  };

  EmbeddedXHR.prototype.getAllResponseHeaders = function () {
    if (this._real) return this._real.getAllResponseHeaders();
    return this._key ? 'content-type: ' + contentTypeOf(this._key) + '\r\n' : '';
  };

  EmbeddedXHR.prototype.overrideMimeType = function () {
    if (this._real) this._real.overrideMimeType.apply(this._real, arguments);
  };

  EmbeddedXHR.prototype.send = function (body) {
    if (this._real) return this._real.send(body);
    var self = this;
    setTimeout(function () {
      var text = FILES[self._key];
      self.status = 200;
      self.statusText = 'OK';
      self.response = text;
      self.responseText = text;
      self._setReadyState(4);
      self._dispatch('progress', { loaded: text.length, total: text.length, lengthComputable: true });
      self._dispatch('load', {});
      self._dispatch('loadend', { loaded: text.length, total: text.length, lengthComputable: true });
    }, 0);
  };

  EmbeddedXHR.prototype.abort = function () {
    if (this._real) this._real.abort();
  };

  EmbeddedXHR.prototype.addEventListener = function (type, listener) {
    (this._listeners[type] = this._listeners[type] || []).push(listener);
  };

  EmbeddedXHR.prototype.removeEventListener = function (type, listener) {
    var list = this._listeners[type] || [];
    var at = list.indexOf(listener);
    if (at >= 0) list.splice(at, 1);
  };

  EmbeddedXHR.prototype._setReadyState = function (state) {
    this.readyState = state;
    this._dispatch('readystatechange', {});
  };

  EmbeddedXHR.prototype._dispatch = function (type, event) {
    var self = this;
    var evt = {};
    for (var k in event) evt[k] = event[k];
    evt.type = type;
    evt.target = evt.currentTarget = self;
    var handler = self['on' + type];
    if (typeof handler === 'function') handler.call(self, evt);
    (self._listeners[type] || []).slice().forEach(function (listener) { listener.call(self, evt); });
  };

  EmbeddedXHR.UNSENT = 0;
  EmbeddedXHR.OPENED = 1;
  EmbeddedXHR.HEADERS_RECEIVED = 2;
  EmbeddedXHR.LOADING = 3;
  EmbeddedXHR.DONE = 4;
  window.XMLHttpRequest = EmbeddedXHR;
})();

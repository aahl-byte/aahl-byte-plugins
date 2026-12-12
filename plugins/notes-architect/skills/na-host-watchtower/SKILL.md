---
name: na-host-watchtower
description: "Make a docsify notes site readable inside Watchtower's file viewer: build notes/watchtower.html, the whole site as one page that answers docsify's requests from embedded copies, and check it, or a video, through the viewer in headless Chromium. Run after na-host-docsify, and again after every change to the notes."
argument-hint: "[notes-root]"
---

# na-host-watchtower

Watchtower's file viewer frames HTML in a sandbox with an opaque origin and no CORS, so a
docsify site opened there cannot fetch its own markdown. The user reads one generated page
instead, `<notes-root>/watchtower.html`, which carries every page inside it.

P = `${CLAUDE_PLUGIN_ROOT}`.

## 1. Host the notes with docsify first

`<notes-root>` must be a built docsify site: run `/notes-architect:na-host-docsify` until
`verify-host.js` passes. A site scaffolded by an older plugin may fail the next step with
"index.html no longer contains"; refresh its shell with
`bash $P/host/docsify/init.sh <notes-root> --refresh`, rebuild, and retry.

## 2. Build the page

```bash
node $P/host/watchtower/build-watchtower.js <notes-root>
```

This writes `watchtower.html`: the site's `index.html` with every `.md` page and
`_notes-map.json` embedded, the stylesheet and site scripts inlined, and two scripts added:

- `embedded-files-shim.js` answers docsify's `fetch` and `XMLHttpRequest` calls for a known
  file from the embedded copy, and sends everything else to the network.
- `route-links.js` makes "open in new tab" land on the right page. Leaf-gate's sign-in
  round trip keeps a URL's query but drops its `#fragment`, so a link opened elsewhere
  carries the docsify route as `?route=`, which the new tab turns back into the hash.

The page is a snapshot: re-run the build after any change to the notes, the manifest or
the docsify build.

## 3. Check it through the viewer

```bash
node $P/host/watchtower/viewer-check.mjs "http://127.0.0.1:<port>/file?path=<url-encoded watchtower.html>" --shot <scratch>/notes.png
node $P/host/watchtower/viewer-check.mjs "<same url>" --click "<a sidebar page title>" --shot <scratch>/page.png
```

`viewer-check.mjs` drives headless Chromium through the local Watchtower viewer, the same
frames and sandbox the user gets, and reports each frame's heading, sidebar and video link
counts, any `[[wikilinks]]` left unrendered, a video player's clock, and console errors.
`--play` presses play on a video page and reads its clock twice, to prove it advances. Find
the viewer's local port with `ss -ltnp` on the Watchtower server's PID; an address
behind the sign-in proxy needs a signed-in browser. Look at each screenshot yourself.

Give the user the page through the Watchtower file viewer, as their CLAUDE.md describes.

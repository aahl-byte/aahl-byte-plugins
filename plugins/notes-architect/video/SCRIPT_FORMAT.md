# script format

A video is one `script.json`. The player plays it beat by beat: each beat puts one caption
on screen and changes the picture as it appears. A beat is the unit of timing. A silent beat
holds for its reading time; a narrated beat lasts as long as its spoken clip.

## shape

```json
{
  "title": "how requests are checked",
  "brand": "Payments Platform",
  "theme": { "accent": "#5ec8d8" },
  "narration": { "pronunciations": [["\\bk8s\\b", "kubernetes"]] },
  "scenes": [ { "id": "intro", "layout": "title", "elements": {}, "beats": [] } ]
}
```

| field | meaning |
|---|---|
| `title` | the page title |
| `brand` | optional small label at the top right of every frame |
| `theme` | optional palette overrides: `bg`, `bg-soft`, `bg-elev`, `border`, `text`, `text-soft`, `heading`, `accent`, `domain`, `hl` (hex colours) |
| `narration` | optional voice settings for `narrate.sh`: `voice_prompt` (absolute path to a reference WAV to clone), `exaggeration`, `cfg_weight`, `temperature`, `pronunciations` (`[regex, spoken]` pairs, tried before the defaults), and `heard_as` for the speech check (`{"what Whisper writes": "the word in say"}`, for the series' own names, such as a brand Whisper spells another way) |
| `scenes` | the scenes, in order |

Every scene has:

| field | meaning |
|---|---|
| `id` | unique within the script |
| `layout` | one of the layouts below |
| `heading` | optional line at the top (not on `title` scenes) |
| `elements` | what the layout draws; every element has an `id` |
| `beats` | the captions, in order, with what each does to the picture |

A beat:

```json
{ "caption": "The app asks the API for the order.", "show": ["app", "api", "a1"], "highlight": ["api"], "flow": ["a1"] }
```

| field | effect, starting the moment the caption appears |
|---|---|
| `caption` | the line shown at the bottom of the screen |
| `say` | what the narrator speaks for this beat (see "writing `say` for the narrator"); write one for every beat of a narrated video |
| `show` | element ids to reveal; they stay for the rest of the scene |
| `hide` | element ids to remove |
| `highlight` | element ids to accent for this beat only |
| `dim` | element ids to fade back for this beat only |
| `flow` | arrow ids (diagram only): a dot travels along each arrow once |
| `hold` | optional extra seconds on screen; 1 to 3 where the picture needs studying |

Elements are hidden until a beat shows them. A scene's `heading` and a title scene's
`title` and `kicker` are always visible.

## layouts

**`title`**: `elements: { "kicker": "part 1", "title": "...", "subtitle": {"id": "sub", "text": "..."} }`.
Opens the video, or marks a chapter.

**`bullets`**: `elements: { "items": [{ "id": "b1", "text": "...", "sub": "optional smaller line" }] }`.
At most 5 items, each a short phrase.

**`diagram`**: boxes and arrows on a 100 × 100 grid (x left to right, y top to bottom). The
heading takes the top 14, so place boxes at y 22 to 92.

```json
"elements": {
  "nodes": [ { "id": "app", "label": "checkout app", "sub": "web client", "kind": "app", "x": 15, "y": 50 } ],
  "arrows": [ { "id": "a1", "from": "app", "to": "api", "label": "POST /orders", "dashed": false, "bend": 0 } ],
  "notes": [ { "id": "n1", "text": "a short callout", "x": 50, "y": 88 } ]
}
```

`kind` sets the box's colour and icon: `person`, `bot`, `app`, `api`, `idp` (an identity
provider), `cloud` (a cloud component), `db`, `token`, `generic`. A box is 350 px wide (about
20 grid units) and 112 px tall (about 12), so keep centres at least 22 apart horizontally and
16 vertically. Labels over 14 characters shrink and over 18 shrink more. `bend` (−30 to 30)
curves an arrow; two arrows between the same boxes need opposite-signed or equal bends so
they separate, and a curved arrow's label sits outside its curve. At most 7 boxes.

**`code`**: a monospace block, such as a request or a decoded token.
`elements: { "lines": [{ "id": "l1", "text": "..." }], "notes": [{ "id": "n1", "line": "l1", "text": "..." }] }`.
At most 16 lines of 60 characters. A note sits to the right of its line.

**`compare`**: two columns.
`elements: { "left": { "title": "...", "items": [{"id", "text"}] }, "right": { ... } }`, at most 5 items a side.

**`statement`**: one large sentence, for the idea a part rests on.
`elements: { "text": { "id": "t", "text": "..." }, "sub": { "id": "s", "text": "optional" } }`.

## captions

- 1 to 2 short sentences, under 160 characters. A silent beat holds for about 3.5 words a
  second (at least 2.5 seconds) plus `hold`.
- One idea per beat. The caption says what the picture means; the picture carries the
  lists, names and values.
- Captions are read, so write terms as they are written. A beat with no `say` is narrated
  from its caption with the common acronyms respelled (`engine/narrate.py`), which works
  but sounds clipped; write `say` instead.

## writing `say` for the narrator

A narrated video needs every beat's `say` written for the ear; the caption stays the short
on-screen line. The narrator is Chatterbox, a local text-to-speech model. It reads exactly
what it is given and has no idea what a symbol means.

- **Say more than the caption.** The caption is a headline; `say` is the explanation a
  teacher would speak while pointing at the picture. One to three full sentences, 15 to 45
  words. The beat lasts as long as the speech, so a fuller `say` also gives the picture time.
- **Stay under 260 characters per beat.** Longer inputs make Chatterbox rush, slur or invent
  words. Split a long thought across two beats instead.
- **Never under 5 words.** Very short inputs come out clipped or oddly stressed. Fold a
  two-word beat into its neighbour.
- **Plain words only.** No symbols, slashes, arrows, brackets, quotes, colons, semicolons,
  ampersands or emoji. "Get, slash, customers" or better "a GET request for the customer";
  "and" not "&"; "or" not "/".
- **Write acronyms plainly, as one word.** Chatterbox reads API, APIs, JWT, AWS, MFA, PII,
  HTTP, HTTPS, URL, ID, IDs, OIDC, JSON, JWKS, SSO, IAM, SPA, CLI, URI, TLS, SDK, ARN, DNS
  and SQL correctly as written. Never space the letters ("A P I"): spaced letters make it
  pause mid-word in some sentence positions, so it says "A P, pause, I". The exceptions,
  tested: OAuth is "oh-auth", PKCE is "pixie", IdP is "identity provider", STS is "S T S",
  RBAC is "role-based access control", GUID is "goo-id", SHA-256 is "shah two
  fifty-six"; RSA reads fine as written; avoid SAML, CORS and "jose" (it says José).
  Numbers are words ("four oh one", "ten forty-two"). Write claim names, codes and IDs the
  way a person would say them, or say what they are ("her object ID", "the audience claim").
- **Punctuation is the only direction it takes.** Commas give short pauses, full stops
  longer ones. End every `say` with a full stop or question mark. Avoid exclamation marks.
- **Talk to the viewer.** Second person, present tense, contractions ("you'll", "it's").
  Refer to the picture ("this arrow", "the box on the right") so sound and picture move
  together.
- **Never read the caption verbatim and never read a list.** The screen carries the list;
  the voice says what it means.

## words the voice misreads

Chatterbox misread these, and the speech check caught each one. Reword around them; a
retake with a new seed rarely fixes a misreading.

| written | heard as | write instead |
|---|---|---|
| dependable | "decundable" | reliable |
| a product name before "vouches" | two other words | the name, then "confirms" |
| options | "auctions" | choices |
| app roles | "operals" | roles your app defines |
| a made-up brand name straight after "a" | a real word that sounds like it | put the name after "the" or "on", or make it plural |
| a product name before "logs" | one invented word | the name, then "records" |
| its switch is on | "it switches on" | the switch is turned on |
| MFA | "NFA", now and then | keep it; the retake fixes it |

Add a row to the project's copy whenever a clip fails twice, and to the plugin's `video/SCRIPT_FORMAT.md` when the word is not particular to the project.

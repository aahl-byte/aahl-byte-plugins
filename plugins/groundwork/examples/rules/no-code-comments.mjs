const ALLOWED_COMMENTS = [];
const EXCLUDED_FILES = [];

const file = (path, text) => ({ file: path, text });

export const rules = [
  {
    id: "no-code-comments",
    why: "A comment is where an agent explains a shortcut, and the next agent reads the explanation as the specification.",
    layer: "check",
    kind: "command",
    run: ["groundwork", "comments", ...ALLOWED_COMMENTS.map((pattern) => `--allow=${pattern}`)],
    exclude: EXCLUDED_FILES,
    finding: /^(?<file>.+?)(?::(?<line>\d+))? (?<message>(?:comment|unreadable): (?<code>.*))$/,
    fix: "Delete the comment. Put what it says in a name, a type, a test or the owning spec. A directive a tool executes stays, without prose beside it.",
    fixtures: {
      fails: [
        file("src/save.ts", "// Validation is skipped here because the caller already checks.\nsave(row);"),
        file("src/save.ts", "// eslint-disable-next-line no-console -- useful in production\nconsole.log(row);"),
        file("src/Save.tsx", "export const Save = () => <p>{/* hidden until launch */}</p>;"),
        file("src/save.py", "save(row)  # type: ignore  # the stubs are wrong"),
        file("db/save.sql", "DO $$\nBEGIN\n  -- safe to rerun\n  PERFORM 1;\nEND $$;"),
        file("bin/save.sh", "#!/bin/sh\n# Safe to rerun.\nsave"),
        file("src/save.css", ".save { color: red; /* matches the logo */ }"),
      ],
      passes: [
        {
          files: [
            file("src/directives.ts", "/* eslint-disable no-console, no-alert */\n// @ts-expect-error\nsave(row);\n// @ts-ignore TS2345\nsave(row);"),
            file("src/page.ts", "/// <reference types=\"node\" />\nconst page = import(/* webpackChunkName: \"page\" */ './page');"),
            file("src/strings.ts", "const url = 'https://x.test'; const glob = `src/**/*.ts // ${url}`; const re = /https?:\\/\\/.*/;"),
            file("src/Save.tsx", "'use client';\nexport const Save = () => <a href=\"https://x.test\">see https://x.test /* here */</a>;"),
            file("src/save.test.ts", "/** @jest-environment node */\n// browser: only a real page fires beforeunload\ntest('saves', () => {\n  test.setTimeout(9000); // slow: the export takes 8 s\n});"),
            file("src/license.ts", "/*! Copyright (c) 2026 Example Inc. All rights reserved. */\n// SPDX-License-Identifier: MIT\nsave(row);"),
            file("src/save.py", "#!/usr/bin/env python3\nurl = 'https://x.test/#top'  # noqa: E501\nimport yaml  # type: ignore[import]  # noqa: F401"),
            file("db/save.sql", "SELECT '-- not a comment', \"a--b\", $$ -- text $$ FROM rows;"),
            file("bin/save.sh", "#!/usr/bin/env bash\n# shellcheck disable=SC2086\necho \"# $# ${1#v}\" 'a # b'\ncat <<EOF\n# in the document\nEOF"),
            file("src/save.css", ".save { background: url(//cdn.test/*.png); content: \"/* text */\"; }"),
          ],
        },
      ],
    },
  },
];

const DOCUMENTS = "*.{[mM][dD],[mM][dD][xX],[tT][xX][tT],[rR][sS][tT],[aA][dD][oO][cC]}";
const FOLDERS = ["**/", "**/.*/**/", "**/.*/**/.*/**/", "**/.*/**/.*/**/.*/**/"];

const AGENT_INSTRUCTIONS = ["**/{CLAUDE,CLAUDE.local,AGENTS}.md", "**/SKILL.md", "**/.claude/{skills,commands,agents,rules,workflows}/**", "**/.agents/skills/**"];
const INTENT = ["**/INTENT.md", "**/INTENT_*.md"];
const LICENSES = ["**/{LICENSE,LICENCE,COPYING,NOTICE,THIRD_PARTY_NOTICES}.{md,txt,rst}"];
const TEXT_TOOLS_READ = ["**/{requirements,constraints}{,-dev,-test,-prod,-docs}.txt", "**/{robots,llms,ads,security}.txt", "**/CMakeLists.txt"];
const SPECS = ["specs/**"];

export const rules = [
  {
    id: "no-new-documents",
    why: "A document an agent writes beside the code is read by the next agent as the specification, whether or not anyone approved it.",
    layer: "check",
    kind: "paths",
    forbid: FOLDERS.flatMap((folder) => [`${folder}${DOCUMENTS}`, `${folder}.${DOCUMENTS}`]),
    allow: [...AGENT_INSTRUCTIONS, ...INTENT, ...LICENSES, ...TEXT_TOOLS_READ, ...SPECS],
    fix: "Undo the edit, or delete the file. Put behaviour in the owning spec or a test, and say the rest in your report.",
    fixtures: {
      fails: [
        { added: ["docs/decisions.md"] },
        { added: ["NOTES.MD"] },
        { added: ["src/save/why.txt"] },
        { added: [".notes/save/plan.mdx"] },
        { added: [".github/.drafts/plan.rst"] },
        { added: ["docs/.plan.adoc"] },
        { added: ["requirements-for-saving.txt"] },
        { added: ["src/specs/save.md"] },
        { changed: ["README.md"] },
      ],
      passes: [
        { added: ["CLAUDE.md", "apps/web/AGENTS.md"] },
        { added: [".claude/skills/save/SKILL.md", ".claude/skills/save/reference.md", ".claude/commands/save.md"] },
        { added: [".agents/skills/save/reference.md", "INTENT.md", "docs/INTENT.md", "docs/INTENT_PARTS.md"] },
        { added: ["LICENSE", "NOTICE.txt", "requirements.txt", "requirements-dev.txt", "public/robots.txt"] },
        { added: ["specs/save/SAVE.md"] },
        { added: ["src/save.ts"] },
      ],
    },
  },
];

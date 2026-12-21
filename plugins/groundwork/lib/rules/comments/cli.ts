import { parseArgs } from "node:util";
import { proseLines } from "./executed.ts";
import { readComments } from "./scan.ts";

const COMMENTS_HELP = `groundwork comments: the comment lines no tool executes, for the no-code-comments rule in examples/rules/

  groundwork comments [--allow <regex>]... [--docstring-decorator <name>]... <file>...

  --allow <regex>  also accept a comment line this matches from end to end, for a comment the repo's own tools read
  --docstring-decorator <name>  a decorator whose functions' docstrings the repo's own code reads when it runs

Reads TypeScript, JavaScript, Python with its docstrings, SQL, shell, CSS, SCSS, Less, YAML, HTML and Dockerfiles;
other files are passed over. A docstring passes when its file reads __doc__ or a known framework registers it.
Prints "<file>:<line> comment: <text>" for each; exits 1 when there is one.`;

export async function commentsCommand(argv: string[]): Promise<number> {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(COMMENTS_HELP);
    return 0;
  }
  let files: string[];
  let allow: RegExp[];
  let decorators: string[];
  try {
    const { values, positionals } = parseArgs({ args: argv, strict: true, allowPositionals: true, options: { allow: { type: "string", multiple: true }, "docstring-decorator": { type: "string", multiple: true } } });
    files = positionals;
    decorators = values["docstring-decorator"] ?? [];
    allow = (values.allow ?? []).map((pattern) => new RegExp(`^(?:${pattern})$`));
  } catch (e) {
    console.error(`groundwork comments: ${(e as Error).message}`);
    return 2;
  }
  const findings = (await readComments(files, decorators)).flatMap((read) => [
    ...(read.unreadable ? [`${read.file} unreadable: ${read.unreadable}`] : []),
    ...proseLines(read, allow).map(({ line, text }) => `${read.file}:${line} comment: ${text}`),
  ]);
  if (findings.length) console.log(findings.join("\n"));
  return findings.length ? 1 : 0;
}

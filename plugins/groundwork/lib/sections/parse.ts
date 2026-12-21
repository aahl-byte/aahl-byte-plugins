export interface Section {
  id: string;
  scope: string;
  file: string;
  line: number;
  text: string;
}

const BEFORE_FIRST_HEADING = "(top)";
const WHOLE_FILE = "(whole file)";

export function sectionsOf(file: string, text: string): Section[] {
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  if (!file.endsWith(".feature")) return headingSections(file, lines);
  return isInEnglish(text) ? scenarioSections(file, lines) : [{ id: `${file} > ${WHOLE_FILE}`, scope: file, file, line: 1, text }];
}

export const sameText = (a: string, b: string): boolean => canonical(a) === canonical(b);

export function canonical(text: string): string {
  const endOfHashLine = "\u0000";
  return text
    .replace(/^[ \t]*#[^\n]*/gm, (line) => `${line} ${endOfHashLine} `)
    .replace(/\s+/g, " ")
    .trim();
}

const isInEnglish = (text: string): boolean => /^\s*#\s*language\s*:\s*(?!en\b)\S/m.exec(text) === null;

function headingSections(file: string, lines: string[]): Section[] {
  const titles: { level: number; title: string }[] = [];
  const timesUsed = new Map<string, number>();
  const sections: Section[] = [];
  let current: Section & { lines: string[] } = open(BEFORE_FIRST_HEADING, 1);
  let fence: string | null = null;
  const frontMatterEnd = lines[0] === "---" ? lines.indexOf("---", 1) : -1;

  function open(name: string, line: number) {
    const used = (timesUsed.get(name) ?? 0) + 1;
    timesUsed.set(name, used);
    return { id: `${file} > ${name}${used > 1 ? ` (${used})` : ""}`, scope: file, file, line, text: "", lines: [] };
  }
  function close() {
    const { lines: body, ...section } = current;
    const text = body.join("\n").trim();
    if (text) sections.push({ ...section, text });
  }

  for (const [i, line] of lines.entries()) {
    const fenceMark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    const heading = fence || i <= frontMatterEnd ? null : /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/.exec(line);
    if (heading) {
      close();
      const level = heading[1].length;
      while (titles.length && titles.at(-1)!.level >= level) titles.pop();
      titles.push({ level, title: heading[2] ?? "" });
      current = open(titles.map((t) => t.title).join(" > "), i + 1);
    }
    current.lines.push(line);
    if (fenceMark && !fence) fence = fenceMark;
    else if (fence && fenceMark?.startsWith(fence) && line.trim() === fenceMark) fence = null;
  }
  close();
  return sections;
}

const KEYWORD = /^\s*(Feature|Rule|Background|Scenario Outline|Scenario Template|Scenario|Examples|Scenarios|Example)\s*:\s*(.*?)\s*$/;
const STARTS_SCENARIO = new Set(["Scenario", "Scenario Outline", "Scenario Template", "Example"]);

function isSourceLine(line: string): boolean {
  const named = /^\s*#?\s*Sources?:\s*(\S.*?)\s*$/.exec(line)?.[1];
  return named !== undefined && named.split(/,?\s+/).every((item) => /^[^\s]*[/*.][^\s.]/.test(item) || item === "**");
}

const isLanguageLine = (line: string): boolean => /^\s*#\s*language\s*:/.test(line);

const DESCRIPTION = " (description)";
const descriptionId = (featureTitle: string): string => `${featureTitle.replaceAll(">", "›")}${DESCRIPTION}`;

export const isDescription = (id: string): boolean => id.endsWith(DESCRIPTION) && !id.includes(">");

const NESTED = "\u0000";
export const nameKey = (id: string): string => (id.includes(">") ? id.replaceAll(">", "›") + NESTED : id);

export function keyUnderTitle(id: string, from: string, to: string): string | undefined {
  const prefix = (description: string) => `${description.slice(0, -DESCRIPTION.length)} › `;
  const key = nameKey(id);
  return key.endsWith(NESTED) && key.startsWith(prefix(from)) ? prefix(to) + key.slice(prefix(from).length) : undefined;
}

interface Container {
  title: string;
  tags: string[];
  background: string[];
}

function scenarioSections(file: string, lines: string[]): Section[] {
  const container = (title: string, tags: string[]): Container => ({ title, tags, background: [] });
  const sections: (Section & { lines: string[] })[] = [];
  let feature = container("", []);
  let rule = container("", []);
  let description: string[] = [];
  let target = description;
  let tags: string[] = [];
  let docString: string | null = null;

  const openDescription = (title: string, line: number, linesAbove: string[]) => {
    description = linesAbove;
    sections.push({ id: descriptionId(title || file), scope: `${file}${DESCRIPTION}`, file, line, text: "", lines: description });
  };
  if (!lines.some((line) => KEYWORD.exec(line)?.[1] === "Feature")) openDescription("", 1, description);

  for (const [i, line] of lines.entries()) {
    const quote = target === description ? undefined : /^\s*("""|```)/.exec(line)?.[1];
    if (docString || quote) {
      if (!docString) docString = quote!;
      else if (quote === docString) docString = null;
      target.push(line);
      continue;
    }
    if (/^\s*@/.test(line)) {
      tags.push(line);
      continue;
    }
    const [, keyword, title] = KEYWORD.exec(line) ?? [];
    if (!keyword) {
      if (target !== description || !(isSourceLine(line) || isLanguageLine(line))) target.push(line);
      continue;
    }
    if (keyword === "Feature") {
      feature = container(title, tags);
      rule = container("", []);
      openDescription(title, i + 1, sections.length ? [] : description);
      description.push(line);
      target = description;
    } else if (keyword === "Rule") {
      rule = container(title, tags);
      description.push(line);
      target = description;
    } else if (keyword === "Background") {
      target = rule.title ? rule.background : feature.background;
      target.push(line);
    } else if (STARTS_SCENARIO.has(keyword)) {
      target = [...feature.tags, ...rule.tags, ...feature.background, ...rule.background, ...tags, line];
      sections.push({ id: `${feature.title} > ${title}`, scope: "scenario", file, line: i + 1, text: "", lines: target });
    } else {
      target.push(...tags, line);
    }
    tags = [];
  }
  description.push(...tags);
  return sections.map(({ lines: body, ...section }) => ({ ...section, text: body.join("\n").trim() })).filter((section) => section.text);
}

import type { BeltProblem } from "./belt-reader.ts";

export type BeltProblemWithItemContext = BeltProblem & {
  displayLabel?: string;
};

type ItemNames = { server?: string; name?: string; tools: string[] };
type SourceLine = { number: number; indent: number; text: string };

function yamlScalar(source: string): string | undefined {
  const value = source.trim();
  if (value.startsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(value);
      return typeof parsed === "string" ? parsed : undefined;
    } catch {
      return undefined;
    }
  }
  if (value.startsWith("'")) {
    if (!value.endsWith("'") || value.length < 2) return undefined;
    return value.slice(1, -1).replaceAll("''", "'");
  }
  const plain = value.replace(/\s+#.*$/, "").trim();
  return plain.length > 0 ? plain : undefined;
}

function mappingValue(line: SourceLine): string | undefined {
  const match = /^(?:-\s+)?([A-Za-z_][A-Za-z0-9_-]*):(?:\s+|$)(.*)$/.exec(
    line.text,
  );
  return match ? yamlScalar(match[2]!) : undefined;
}

function itemBlocks(lines: SourceLine[]): SourceLine[][] {
  const itemsLine = lines.find((line) =>
    /^items\s*:\s*(?:#.*)?$/.test(line.text),
  );
  if (!itemsLine) return [];
  const start = lines.indexOf(itemsLine) + 1;
  const first = lines
    .slice(start)
    .find((line) => line.indent > itemsLine.indent);
  if (!first) return [];
  const indent = first.indent;
  const entries: SourceLine[][] = [];
  let current: SourceLine[] | undefined;
  for (const line of lines.slice(start)) {
    if (line.indent <= itemsLine.indent) break;
    if (line.indent === indent && /^-(?:\s|$)/.test(line.text)) {
      current = [];
      entries.push(current);
    }
    if (current) current.push(line);
  }
  return entries;
}

function namesFromYaml(text: string): ItemNames[] {
  const lines = text.split(/\r?\n/).flatMap((raw, index) => {
    const clean = raw.replace(/\s+#.*$/, "");
    if (!clean.trim()) return [];
    return [
      {
        number: index + 1,
        indent: clean.length - clean.trimStart().length,
        text: clean.trimStart(),
      },
    ];
  });
  return itemBlocks(lines).map((block) => {
    const itemIndent = block[0]!.indent;
    const direct = block.filter((line) => line.indent === itemIndent + 2);
    const server = direct.find((line) => /^server\s*:/.test(line.text));
    const name = direct.find((line) => /^name\s*:/.test(line.text));
    const toolsLine = direct.find((line) => /^tools\s*:/.test(line.text));
    let tools: string[] = [];
    if (toolsLine) {
      const toolIndent = toolsLine.indent + 2;
      let active = false;
      for (const line of block) {
        if (line.number <= toolsLine.number) continue;
        if (line.indent < toolIndent) break;
        if (line.indent === toolIndent && /^-(?:\s|$)/.test(line.text)) {
          active = true;
          const toolName = mappingValue(line);
          if (toolName) tools.push(toolName);
          continue;
        }
        if (
          active &&
          line.indent === toolIndent + 2 &&
          /^name\s*:/.test(line.text)
        ) {
          const toolName = mappingValue(line);
          if (toolName) tools.push(toolName);
        }
      }
    }
    return {
      ...(server ? { server: mappingValue(server) } : {}),
      ...(name ? { name: mappingValue(name) } : {}),
      tools,
    };
  });
}

function namesFromJson(text: string): ItemNames[] | undefined {
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!root || typeof root !== "object" || !Array.isArray((root as any).items))
    return [];
  return (root as any).items.map((item: any) => ({
    ...(typeof item?.server === "string" ? { server: item.server } : {}),
    ...(typeof item?.name === "string" ? { name: item.name } : {}),
    tools: Array.isArray(item?.tools)
      ? item.tools.flatMap((tool: any) =>
          typeof tool?.name === "string" ? [tool.name] : [],
        )
      : [],
  }));
}

function unique(values: string[], value: string | undefined): boolean {
  return (
    value !== undefined &&
    values.filter((entry) => entry === value).length === 1
  );
}

function contextLabel(field: string, items: ItemNames[]): string | undefined {
  const match = /^items\[(\d+)\](?:\.tools\[(\d+)\])?/.exec(field);
  if (!match) return undefined;
  const item = items[Number(match[1])];
  if (!item) return undefined;
  const servers = items.flatMap((entry) =>
    entry.server ? [entry.server] : [],
  );
  const names = items.flatMap((entry) => (entry.name ? [entry.name] : []));
  if (match[2] !== undefined) {
    const toolName = item.tools[Number(match[2])];
    if (!unique(servers, item.server) || !unique(item.tools, toolName))
      return undefined;
    return `${item.server} / ${toolName}`;
  }
  if (item.server && unique(servers, item.server)) return item.server;
  if (item.name && unique(names, item.name)) return item.name;
  return undefined;
}

/** Add a source-derived display label while preserving every reader problem field. */
export function addBeltProblemItemContext(
  text: string,
  problems: readonly BeltProblem[],
): BeltProblemWithItemContext[] {
  const items = text.trimStart().startsWith("{")
    ? (namesFromJson(text) ?? namesFromYaml(text))
    : namesFromYaml(text);
  return problems.map((problem) => {
    const displayLabel = contextLabel(problem.field, items);
    return displayLabel ? { ...problem, displayLabel } : { ...problem };
  });
}

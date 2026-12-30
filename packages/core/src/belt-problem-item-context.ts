import type { BeltProblem } from "./belt-reader.ts";
import { parse as parseYaml } from "yaml";

export type BeltProblemWithItemContext = BeltProblem & {
  displayLabel?: string;
};

type ItemNames = {
  server?: string;
  name?: string;
  tools: (string | undefined)[];
};

function namesFromYaml(text: string): ItemNames[] {
  try {
    const root: unknown = parseYaml(text);
    if (
      !root ||
      typeof root !== "object" ||
      !Array.isArray((root as any).items)
    )
      return [];
    return (root as any).items.map((item: any) => ({
      ...(typeof item?.server === "string" ? { server: item.server } : {}),
      ...(typeof item?.name === "string" ? { name: item.name } : {}),
      tools: Array.isArray(item?.tools)
        ? item.tools.map((tool: any) =>
            typeof tool?.name === "string" ? tool.name : undefined,
          )
        : [],
    }));
  } catch {
    return [];
  }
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
      ? item.tools.map((tool: any) =>
          typeof tool?.name === "string" ? tool.name : undefined,
        )
      : [],
  }));
}

function unique(
  values: (string | undefined)[],
  value: string | undefined,
): boolean {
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

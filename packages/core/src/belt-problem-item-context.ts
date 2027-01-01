import type { BeltProblem } from "./belt-reader.ts";
import { parse as parseYaml } from "yaml";

export type BeltProblemWithItemContext = BeltProblem & {
  displayLabel?: string;
};

function isMapping(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function usableName(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function itemsFromYaml(text: string): unknown[] {
  try {
    const root: unknown = parseYaml(text);
    return isMapping(root) && Array.isArray(root.items) ? root.items : [];
  } catch {
    return [];
  }
}

function indexLabels(items: unknown[]) {
  const labels = new Map<string, string>();
  const counts = new Map<string, number>();
  const serverCounts = new Map<string, number>();

  // Count source locations, including those with no problems, once per document.
  function add(path: string, label: unknown) {
    if (!usableName(label)) return;
    labels.set(path, label);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }

  items.forEach((item, index) => {
    if (!isMapping(item)) return;
    const path = `items[${index}]`;
    if (item.kind === "skill") {
      add(path, item.name);
      return;
    }
    if (item.kind !== "tool") return;
    const server = item.server;
    if (!usableName(server)) {
      // Keep the item's own name as a hint only for an absent server field.
      if (!("server" in item)) add(`${path}.server`, item.name);
      return;
    }

    add(path, server);
    serverCounts.set(server, (serverCounts.get(server) ?? 0) + 1);
    if (!Array.isArray(item.tools)) return;
    item.tools.forEach((tool, toolIndex) => {
      if (isMapping(tool) && usableName(tool.name))
        add(`${path}.tools[${toolIndex}]`, `${server} / ${tool.name}`);
    });
  });

  return function contextLabel(field: string): string | undefined {
    const match = /^(items\[\d+\])(?:\.tools\[\d+\])?/.exec(field);
    if (!match) return undefined;
    const [parent, item] = match;
    if (parent !== item) {
      // A skill namesake leaves the server unique, but a second server does not.
      const server = labels.get(item);
      if (!server || serverCounts.get(server) !== 1) return undefined;
    }
    const label = labels.get(field) ?? labels.get(parent);
    return label && counts.get(label) === 1 ? label : undefined;
  };
}

/** Add a source-derived display label while preserving every reader problem field. */
export function addBeltProblemItemContext(
  text: string,
  problems: readonly BeltProblem[],
): BeltProblemWithItemContext[] {
  const contextLabel = indexLabels(itemsFromYaml(text));
  return problems.map((problem) => {
    const displayLabel = contextLabel(problem.field);
    return displayLabel ? { ...problem, displayLabel } : { ...problem };
  });
}

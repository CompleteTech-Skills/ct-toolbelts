import type { BeltProblem, ReadBeltResult } from "./belt-reader.ts";

export type BeltDiagnosticGroupKind =
  "header" | "item" | "tool" | "unclassified";

export type BeltDiagnosticGroup = {
  id: string;
  kind: BeltDiagnosticGroupKind;
  label: string;
  itemIndex?: number;
  toolIndex?: number;
  firstLine: number;
  problems: BeltProblem[];
};

export type BeltDiagnosticOutline =
  | { ok: true; groups: [] }
  | { ok: false; groups: BeltDiagnosticGroup[]; totalProblems: number };

const TOOL_PATH = /^items\[(0|[1-9]\d*)\]\.tools\[(0|[1-9]\d*)\](?:$|\.|\[)/;
const ITEM_PATH = /^items\[(0|[1-9]\d*)\](?:$|\.|\[)/;

const KIND_ORDER: Record<BeltDiagnosticGroupKind, number> = {
  unclassified: 0,
  header: 1,
  item: 2,
  tool: 3,
};

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

type GroupMeta = {
  id: string;
  kind: BeltDiagnosticGroupKind;
  label: string;
  itemIndex?: number;
  toolIndex?: number;
};

function classifyField(field: string): GroupMeta {
  const toolMatch = TOOL_PATH.exec(field);
  if (toolMatch) {
    const itemIndex = Number(toolMatch[1]);
    const toolIndex = Number(toolMatch[2]);
    return {
      id: `items[${itemIndex}].tools[${toolIndex}]`,
      kind: "tool",
      label: `Item ${itemIndex + 1}, tool ${toolIndex + 1} (items[${itemIndex}].tools[${toolIndex}])`,
      itemIndex,
      toolIndex,
    };
  }

  const itemMatch = ITEM_PATH.exec(field);
  if (itemMatch) {
    const itemIndex = Number(itemMatch[1]);
    return {
      id: `items[${itemIndex}]`,
      kind: "item",
      label: `Item ${itemIndex + 1} (items[${itemIndex}])`,
      itemIndex,
    };
  }

  if (
    field.length === 0 ||
    field === "$" ||
    field.startsWith("$.") ||
    field.startsWith("$[")
  ) {
    return {
      id: "unclassified",
      kind: "unclassified",
      label: "Unclassified syntax or document problems",
    };
  }

  return {
    id: "header",
    kind: "header",
    label: "Belt header",
  };
}

function copyProblem(problem: BeltProblem): BeltProblem {
  return {
    line: problem.line,
    field: problem.field,
    message: problem.message,
    fix: problem.fix,
  };
}

/**
 * Group problems from a readBelt result under the belt header, individual item,
 * nested tool, or unclassified syntax errors without reparsing input or
 * returning any partial belt.
 */
export function buildBeltDiagnosticOutline(
  result: ReadBeltResult,
): BeltDiagnosticOutline {
  if (result.ok) {
    return { ok: true, groups: [] };
  }

  const groupsById = new Map<
    string,
    { meta: GroupMeta; entries: { problem: BeltProblem; order: number }[] }
  >();

  result.problems.forEach((rawProblem, order) => {
    const problem = copyProblem(rawProblem);
    const meta = classifyField(problem.field);
    let bucket = groupsById.get(meta.id);
    if (!bucket) {
      bucket = { meta, entries: [] };
      groupsById.set(meta.id, bucket);
    }
    bucket.entries.push({ problem, order });
  });

  const groups: BeltDiagnosticGroup[] = [];
  for (const { meta, entries } of groupsById.values()) {
    entries.sort(
      (a, b) =>
        a.problem.line - b.problem.line ||
        compareText(a.problem.field, b.problem.field) ||
        compareText(a.problem.message, b.problem.message) ||
        compareText(a.problem.fix, b.problem.fix) ||
        a.order - b.order,
    );
    const problems = entries.map((entry) => entry.problem);
    const group: BeltDiagnosticGroup = {
      id: meta.id,
      kind: meta.kind,
      label: meta.label,
      firstLine: problems[0]!.line,
      problems,
    };
    if (meta.itemIndex !== undefined) {
      group.itemIndex = meta.itemIndex;
    }
    if (meta.toolIndex !== undefined) {
      group.toolIndex = meta.toolIndex;
    }
    groups.push(group);
  }

  groups.sort(
    (a, b) =>
      a.firstLine - b.firstLine ||
      KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
      (a.itemIndex ?? -1) - (b.itemIndex ?? -1) ||
      (a.toolIndex ?? -1) - (b.toolIndex ?? -1) ||
      compareText(a.id, b.id),
  );

  return {
    ok: false,
    groups,
    totalProblems: result.problems.length,
  };
}

/**
 * Format a failed readBelt result as a grouped plain-text repair list ordered
 * by each group's first affected line, retaining original field paths, line
 * numbers, messages, and fixes.
 */
export function formatBeltDiagnosticOutline(result: ReadBeltResult): string {
  const outline = buildBeltDiagnosticOutline(result);
  if (outline.ok) {
    return "No validation problems.";
  }

  if (outline.groups.length === 0) {
    return "Belt validation failed with no reported details.";
  }

  const sections = outline.groups.map((group) => {
    const lines = [`${group.label} (first line ${group.firstLine}):`];
    for (const problem of group.problems) {
      lines.push(
        `  - line ${problem.line} | ${problem.field}: ${problem.message}`,
      );
      lines.push(`    fix: ${problem.fix}`);
    }
    return lines.join("\n");
  });

  return sections.join("\n\n");
}

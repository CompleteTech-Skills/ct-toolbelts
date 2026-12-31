import {
  parseBeltSource,
  type BeltProblem,
  type ReadBeltResult,
} from "./belt-reader.ts";

export type BeltDiagnosticParentKind =
  "document" | "document-field" | "server" | "tool" | "skill" | "item";

export type BeltDiagnosticParentProblem = BeltProblem & { ordinal: number };

export type BeltDiagnosticParentGroup = {
  id: string;
  kind: BeltDiagnosticParentKind;
  firstOrdinal: number;
  itemIndex?: number;
  toolIndex?: number;
  problems: BeltDiagnosticParentProblem[];
};

export type BeltDiagnosticParentGroups =
  | {
      ok: true;
      groups: [];
      totalProblems: 0;
      affectedItems: 0;
      distinctTools: 0;
    }
  | {
      ok: false;
      groups: BeltDiagnosticParentGroup[];
      totalProblems: number;
      affectedItems: number;
      distinctTools: number;
    };

type Parent = {
  id: string;
  kind: BeltDiagnosticParentKind;
  itemIndex?: number;
  toolIndex?: number;
};

type ToolIdentity = { server: string; name: string };

const usableIdentity = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

const TOOL_FIELD = /^items\[(0|[1-9]\d*)\]\.tools\[(0|[1-9]\d*)\](?:$|\.|\[)/;
const ITEM_FIELD = /^items\[(0|[1-9]\d*)\](?:$|\.|\[)/;
const SKILL_FIELDS = new Set(["name", "repo", "path", "commit", "found_on"]);
const SERVER_FIELDS = new Set(["server", "package", "url", "tools"]);

function parentFor(
  field: string,
  declaredItemKinds: readonly unknown[],
): Parent {
  const toolMatch = TOOL_FIELD.exec(field);
  if (toolMatch) {
    const itemIndex = Number(toolMatch[1]);
    const toolIndex = Number(toolMatch[2]);
    return {
      id: `items[${itemIndex}].tools[${toolIndex}]`,
      kind: "tool",
      itemIndex,
      toolIndex,
    };
  }

  const itemMatch = ITEM_FIELD.exec(field);
  if (itemMatch) {
    const itemIndex = Number(itemMatch[1]);
    const suffix = field.slice(itemMatch[0].length).replace(/^[.[]/, "");
    const fieldName = suffix.split(/[.[]/, 1)[0] ?? "";
    const declaredKind = declaredItemKinds[itemIndex];
    const kind =
      declaredKind === "skill" || declaredKind === "tool"
        ? declaredKind === "tool"
          ? "server"
          : "skill"
        : SKILL_FIELDS.has(fieldName)
          ? "skill"
          : SERVER_FIELDS.has(fieldName)
            ? "server"
            : "item";
    return { id: `items[${itemIndex}]`, kind, itemIndex };
  }

  if (field === "$" || field.startsWith("$.") || field.startsWith("$[")) {
    return { id: "document", kind: "document" };
  }
  return { id: `document:${field}`, kind: "document-field" };
}

/** Group reader problems by the smallest repairable document, item, or tool parent. */
export function groupBeltProblemsByParent(
  result: ReadBeltResult,
  source: string,
): BeltDiagnosticParentGroups {
  if (result.ok) {
    return {
      ok: true,
      groups: [],
      totalProblems: 0,
      affectedItems: 0,
      distinctTools: 0,
    };
  }

  const buckets = new Map<
    string,
    { parent: Parent; problems: BeltDiagnosticParentProblem[] }
  >();
  let declaredItemKinds: unknown[] = [];
  let declaredToolIdentities: (ToolIdentity | undefined)[][] = [];
  try {
    const document: unknown = parseBeltSource(source).value;
    if (
      typeof document === "object" &&
      document !== null &&
      "items" in document
    ) {
      const items = (document as { items?: unknown }).items;
      if (Array.isArray(items)) {
        declaredItemKinds = items.map((item) =>
          typeof item === "object" && item !== null && "kind" in item
            ? (item as { kind?: unknown }).kind
            : undefined,
        );
        declaredToolIdentities = items.map((item) => {
          if (typeof item !== "object" || item === null || !("tools" in item)) {
            return [];
          }
          const server = "server" in item ? item.server : undefined;
          const tools = item.tools;
          if (!usableIdentity(server) || !Array.isArray(tools)) {
            return [];
          }
          return tools.map((tool): ToolIdentity | undefined =>
            typeof tool === "object" &&
            tool !== null &&
            "name" in tool &&
            usableIdentity(tool.name)
              ? { server, name: tool.name }
              : undefined,
          );
        });
      }
    }
  } catch {
    // Fall back to the diagnostic field names when the source is malformed.
  }
  result.problems.forEach((problem, ordinal) => {
    const parent = parentFor(problem.field, declaredItemKinds);
    let bucket = buckets.get(parent.id);
    if (!bucket) {
      bucket = { parent, problems: [] };
      buckets.set(parent.id, bucket);
    } else if (
      bucket.parent.kind === "item" &&
      (parent.kind === "skill" || parent.kind === "server")
    ) {
      bucket.parent.kind = parent.kind;
    }
    bucket.problems.push({ ...problem, ordinal });
  });

  const groups = [...buckets.values()]
    .map(({ parent, problems }): BeltDiagnosticParentGroup => ({
      ...parent,
      firstOrdinal: problems[0]!.ordinal,
      problems,
    }))
    .sort((left, right) => left.firstOrdinal - right.firstOrdinal);
  const affectedItems = new Set(
    groups.flatMap((group) =>
      group.itemIndex === undefined ? [] : [group.itemIndex],
    ),
  ).size;
  const toolGroups = groups.filter((group) => group.kind === "tool");
  const distinctToolIdentities = new Set<string>();
  let unidentifiableTools = 0;
  for (const group of toolGroups) {
    const identity =
      group.itemIndex === undefined || group.toolIndex === undefined
        ? undefined
        : declaredToolIdentities[group.itemIndex]?.[group.toolIndex];
    if (identity) {
      distinctToolIdentities.add(
        JSON.stringify([identity.server, identity.name]),
      );
    } else {
      unidentifiableTools += 1;
    }
  }
  const distinctTools = distinctToolIdentities.size + unidentifiableTools;

  return {
    ok: false,
    groups,
    totalProblems: result.problems.length,
    affectedItems,
    distinctTools,
  };
}

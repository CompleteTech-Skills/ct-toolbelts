import {
  ensureBeltSourceParseable,
  parseBeltSource,
  type BeltProblem,
  type ReadBeltResult,
} from "./belt-reader.ts";

export type BeltCorrectionSession = {
  remaining: BeltProblem[];
  resolved: BeltProblem[];
  newlyReported: BeltProblem[];
};

type DiagnosticContext = { problem: BeltProblem; key: string };

export type BeltCorrectionContext = {
  source: "mapping" | "non-mapping" | "unreadable";
  problems: BeltProblem[];
  items: readonly unknown[];
};

/** Keep readBelt's diagnostics and use the reader's own values for matching. */
export function beltCorrectionContext(
  result: ReadBeltResult,
  text: string,
): BeltCorrectionContext {
  if (result.ok)
    return { source: "mapping", problems: [], items: result.belt.items };

  const { problems } = result;
  let root: unknown;
  try {
    // parseBeltSource alone does not enforce the byte and data depth limits.
    ensureBeltSourceParseable(text);
    root = parseBeltSource(text).value;
  } catch {
    return { source: "unreadable", problems, items: [] };
  }
  if (root === null || typeof root !== "object" || Array.isArray(root))
    return { source: "non-mapping", problems, items: [] };

  const items = "items" in root && Array.isArray(root.items) ? root.items : [];
  return { source: "mapping", problems, items };
}

function fieldSegments(field: string): (string | number)[] | undefined {
  if (!field.startsWith("items[")) return undefined;
  const segments: (string | number)[] = [];
  const pattern = /(?:^|\.)([^.[\]]+)|\[(\d+)\]/g;
  for (const match of field.matchAll(pattern)) {
    segments.push(match[2] === undefined ? match[1]! : Number(match[2]));
  }
  return segments.length > 1 ? segments : undefined;
}

function normalizedField(field: string): string {
  return field.replace(/\[\d+\]/g, "[]");
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, entry]) => [key, canonicalize(entry)]),
    );
  }
  return value;
}

function deleteFieldContext(
  item: unknown,
  segments: (string | number)[],
): unknown {
  const cloned = structuredClone(item);
  let current: unknown = cloned;
  for (let index = 2; index < segments.length - 1; index++) {
    const segment = segments[index]!;
    if (current === null || typeof current !== "object") return cloned;
    current = (current as Record<string | number, unknown>)[segment];
  }
  const last = segments.at(-1)!;
  if (
    current !== null &&
    typeof current === "object" &&
    !Array.isArray(current)
  ) {
    delete (current as Record<string | number, unknown>)[last];
  }
  return cloned;
}

function contexts({
  problems,
  items,
}: BeltCorrectionContext): DiagnosticContext[] {
  return problems.map((problem) => {
    const segments = fieldSegments(problem.field);
    if (!segments) return { problem, key: fallbackKey(problem) };
    const itemIndex = segments[1];
    if (typeof itemIndex !== "number" || !items[itemIndex])
      return { problem, key: fallbackKey(problem) };
    const context = deleteFieldContext(items[itemIndex], segments);
    return {
      problem,
      key: JSON.stringify([
        normalizedField(problem.field),
        problem.message,
        problem.fix,
        canonicalize(context),
      ]),
    };
  });
}

function fallbackKey(problem: BeltProblem): string {
  return JSON.stringify([
    normalizedField(problem.field),
    problem.message,
    problem.fix,
    "source context unavailable",
  ]);
}

function counts(entries: DiagnosticContext[]): Map<string, number> {
  const result = new Map<string, number>();
  for (const entry of entries)
    result.set(entry.key, (result.get(entry.key) ?? 0) + 1);
  return result;
}

export function compareBeltCorrectionSession(
  previous: ReadBeltResult,
  previousText: string,
  current: ReadBeltResult,
  currentText: string,
): BeltCorrectionSession {
  return compareBeltCorrectionContexts(
    beltCorrectionContext(previous, previousText),
    beltCorrectionContext(current, currentText),
  );
}

export function compareBeltCorrectionContexts(
  previous: BeltCorrectionContext,
  current: BeltCorrectionContext,
): BeltCorrectionSession {
  const before = contexts(previous);
  const after = contexts(current);
  const beforeCounts = counts(before);
  const afterCounts = counts(after);
  const remainingKeys = new Set<string>();
  const resolved: BeltProblem[] = [];
  const newlyReported: BeltProblem[] = [];

  for (const entry of before) {
    if (beforeCounts.get(entry.key) === 1 && afterCounts.get(entry.key) === 1) {
      remainingKeys.add(entry.key);
    } else {
      resolved.push(entry.problem);
    }
  }
  for (const entry of after) {
    if (remainingKeys.has(entry.key)) {
      // Keep the current reader's order and coordinates for outstanding issues.
    } else if (
      beforeCounts.get(entry.key) !== 1 ||
      afterCounts.get(entry.key) !== 1
    ) {
      newlyReported.push(entry.problem);
    }
  }
  const remaining = after
    .filter((entry) => remainingKeys.has(entry.key))
    .map((entry) => entry.problem);
  return { remaining, resolved, newlyReported };
}

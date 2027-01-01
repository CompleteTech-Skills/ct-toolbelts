import {
  isListCurrent,
  type BeltList,
  type BeltListResult,
} from "./belt-list.ts";

export type PublicListOrderDiagnostic =
  | { kind: "current" }
  | { kind: "formatting" }
  | { kind: "unreadable"; source: "committed" | "built" }
  | {
      kind: "ordering";
      misplaced: {
        file: string;
        expectedPosition: number;
        observedPosition: number;
      }[];
    }
  | {
      kind: "entries";
      missing: string[];
      extra: string[];
      repeated: string[];
      changed: string[];
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const ENVELOPE_KEYS = ["list_version", "belts"] as const;

function hasExactEnvelopeKeys(value: Record<string, unknown>): boolean {
  const keys = Object.getOwnPropertyNames(value);
  return (
    keys.length === ENVELOPE_KEYS.length &&
    ENVELOPE_KEYS.every((key) => Object.hasOwn(value, key))
  );
}

function parseList(text: string): BeltList | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (
    !isRecord(value) ||
    !hasExactEnvelopeKeys(value) ||
    value.list_version !== 1 ||
    !Array.isArray(value.belts) ||
    !value.belts.every(
      (entry) => isRecord(entry) && typeof entry.file === "string",
    )
  ) {
    return undefined;
  }
  return value as unknown as BeltList;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(",")}]`;
  }
  if (isRecord(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

function countFiles(entries: readonly { file: string }[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { file } of entries) {
    counts.set(file, (counts.get(file) ?? 0) + 1);
  }
  return counts;
}

export function diagnosePublicListOrder(
  committedText: string,
  built: BeltListResult,
): PublicListOrderDiagnostic {
  if (!built.ok) {
    return { kind: "unreadable", source: "built" };
  }
  if (isListCurrent(committedText, built.text)) {
    return { kind: "current" };
  }

  const committed = parseList(committedText);
  if (committed === undefined) {
    return { kind: "unreadable", source: "committed" };
  }

  const expectedEntries = built.list.belts;
  const observedEntries = committed.belts;
  const expectedCounts = countFiles(expectedEntries);
  const observedCounts = countFiles(observedEntries);
  const repeated = [...observedCounts]
    .filter(([, count]) => count > 1)
    .map(([file]) => file);
  const missing = [...expectedCounts]
    .filter(([file, count]) => (observedCounts.get(file) ?? 0) < count)
    .map(([file]) => file);
  const extra = [...observedCounts]
    .filter(([file, count]) => count > (expectedCounts.get(file) ?? 0))
    .map(([file]) => file);

  const observedByFile = new Map(
    observedEntries.map((entry) => [entry.file, entry]),
  );
  const changed = expectedEntries
    .filter(
      (entry) =>
        observedCounts.get(entry.file) === 1 &&
        expectedCounts.get(entry.file) === 1 &&
        canonical(entry) !== canonical(observedByFile.get(entry.file)),
    )
    .map((entry) => entry.file);

  if (
    missing.length === 0 &&
    extra.length === 0 &&
    repeated.length === 0 &&
    changed.length === 0
  ) {
    const expectedPositions = new Map(
      expectedEntries.map((entry, index) => [entry.file, index + 1]),
    );
    const misplaced = observedEntries.flatMap((entry, index) => {
      const expectedPosition = expectedPositions.get(entry.file);
      if (expectedPosition === undefined || expectedPosition === index + 1) {
        return [];
      }
      return [
        { file: entry.file, expectedPosition, observedPosition: index + 1 },
      ];
    });
    if (misplaced.length > 0) {
      return { kind: "ordering", misplaced };
    }
  }

  if (
    missing.length > 0 ||
    extra.length > 0 ||
    repeated.length > 0 ||
    changed.length > 0
  ) {
    return { kind: "entries", missing, extra, repeated, changed };
  }

  // The entries match once object key order and JSON whitespace are ignored.
  // At this point, the remaining difference is serialization formatting.
  if (canonical(committed) === canonical(built.list)) {
    return { kind: "formatting" };
  }
  return { kind: "unreadable", source: "committed" };
}

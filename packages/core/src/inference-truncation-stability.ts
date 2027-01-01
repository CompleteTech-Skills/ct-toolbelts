import type { Category, IndexEntry, Task } from "./index-entry.ts";
import { inferFields } from "./infer-fields.ts";

export const TRUNCATION_FIELDS = ["tasks", "category", "useCases"] as const;
export type TruncationField = (typeof TRUNCATION_FIELDS)[number];
export type TruncationExpected = {
  tasks?: Task[];
  category?: Category;
  useCases?: string[];
};
export type InferenceTruncationPair = {
  id: string;
  full: IndexEntry;
  abbreviated: IndexEntry;
  expected?: TruncationExpected;
};
export type TruncationBucket = { count: number; ids: string[] };
export type TruncationTransition =
  "gained" | "lost" | "changed" | "unchanged" | "unchanged-abstention";
export type TruncationFieldDetail = {
  transition: TruncationTransition;
  fullValue?: unknown;
  abbreviatedValue?: unknown;
  statedPreserved: boolean;
  labelled?: {
    full: "correct" | "wrong" | "empty";
    abbreviated: "correct" | "wrong" | "empty";
  };
};
export type TruncationAccuracy = {
  labelled: number;
  fullCorrect: number;
  abbreviatedCorrect: number;
  correctAnswersLost: string[];
  mistakesCorrected: string[];
};
export type TruncationFieldReport = {
  gained: TruncationBucket;
  lost: TruncationBucket;
  changed: TruncationBucket;
  unchanged: TruncationBucket;
  unchangedAbstentions: TruncationBucket;
  accuracy: TruncationAccuracy;
};
export type InferenceTruncationStabilityReport = {
  pairs: number;
  validationBasis: "supplied-pairs-only";
  realAccuracyClaimed: false;
  fields: Record<TruncationField, TruncationFieldReport>;
  pairDetails: Array<{
    id: string;
    sourceTagsPreserved: boolean;
    fields: Record<TruncationField, TruncationFieldDetail>;
  }>;
};

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

function sameValue(
  field: TruncationField,
  left: unknown,
  right: unknown,
): boolean {
  if (field === "category") return left === right;
  if (
    !Array.isArray(left) ||
    !Array.isArray(right) ||
    left.length !== right.length
  ) {
    return false;
  }
  const a = left.map(canonical).sort();
  const b = right.map(canonical).sort();
  return a.every((value, index) => value === b[index]);
}

function bucket(): TruncationBucket {
  return { count: 0, ids: [] };
}

function fieldReport(): TruncationFieldReport {
  return {
    gained: bucket(),
    lost: bucket(),
    changed: bucket(),
    unchanged: bucket(),
    unchangedAbstentions: bucket(),
    accuracy: {
      labelled: 0,
      fullCorrect: 0,
      abbreviatedCorrect: 0,
      correctAnswersLost: [],
      mistakesCorrected: [],
    },
  };
}

function record(target: TruncationBucket, id: string): void {
  target.count++;
  target.ids.push(id);
}

function validatePair(pair: InferenceTruncationPair, seen: Set<string>): void {
  if (typeof pair.id !== "string" || pair.id.trim() === "") {
    throw new TypeError("pair.id must be a non-empty string");
  }
  if (seen.has(pair.id)) throw new TypeError(`duplicate pair id: ${pair.id}`);
  seen.add(pair.id);
  if (pair.full?.id !== pair.id || pair.abbreviated?.id !== pair.id) {
    throw new TypeError(`paired entry id mismatch for ${pair.id}`);
  }
  if (pair.full.name !== pair.abbreviated.name) {
    throw new TypeError(`paired entry name mismatch for ${pair.id}`);
  }
  const full = { ...pair.full, description: undefined };
  const abbreviated = { ...pair.abbreviated, description: undefined };
  if (canonical(full) !== canonical(abbreviated)) {
    throw new TypeError(
      `paired entries differ in non-description fields for ${pair.id}`,
    );
  }
}

function outcome(
  field: TruncationField,
  value: unknown,
  expected: unknown,
): "correct" | "wrong" | "empty" {
  if (
    value === undefined ||
    (field === "category" && value === "other" && expected !== "other")
  ) {
    return "empty";
  }
  return sameValue(field, value, expected) ? "correct" : "wrong";
}

function transition(
  field: TruncationField,
  full: unknown,
  abbreviated: unknown,
): TruncationTransition {
  if (field === "category") {
    if (full === "other") full = undefined;
    if (abbreviated === "other") abbreviated = undefined;
  }
  const hasFull = full !== undefined;
  const hasAbbreviated = abbreviated !== undefined;
  if (!hasFull && !hasAbbreviated) return "unchanged-abstention";
  if (!hasFull) return "gained";
  if (!hasAbbreviated) return "lost";
  return sameValue(field, full, abbreviated) ? "unchanged" : "changed";
}

/**
 * Measures rule-based inference on explicitly supplied full and abbreviated
 * listing pairs. This synthetic or supplied-pair evaluation says nothing about
 * whether any source actually truncates listings or about population accuracy.
 */
export function measureInferenceTruncationStability(
  pairs: readonly InferenceTruncationPair[],
  infer = inferFields,
): InferenceTruncationStabilityReport {
  const fields: Record<TruncationField, TruncationFieldReport> = {
    tasks: fieldReport(),
    category: fieldReport(),
    useCases: fieldReport(),
  };
  const seen = new Set<string>();
  const pairDetails: InferenceTruncationStabilityReport["pairDetails"] = [];

  for (const pair of pairs) {
    validatePair(pair, seen);
    const full = infer(structuredClone(pair.full));
    const abbreviated = infer(structuredClone(pair.abbreviated));
    const details = {} as Record<TruncationField, TruncationFieldDetail>;

    for (const field of TRUNCATION_FIELDS) {
      const fullValue = full[field]?.value;
      const abbreviatedValue = abbreviated[field]?.value;
      const changed = transition(field, fullValue, abbreviatedValue);
      record(
        fields[field][
          changed === "unchanged-abstention" ? "unchangedAbstentions" : changed
        ],
        pair.id,
      );
      const statedPreserved =
        (pair.full[field]?.origin !== "stated" ||
          (full[field]?.origin === "stated" &&
            sameValue(field, fullValue, pair.full[field].value))) &&
        (pair.abbreviated[field]?.origin !== "stated" ||
          (abbreviated[field]?.origin === "stated" &&
            sameValue(field, abbreviatedValue, pair.abbreviated[field].value)));
      const detail: TruncationFieldDetail = {
        transition: changed,
        fullValue,
        abbreviatedValue,
        statedPreserved,
      };
      const expected = pair.expected?.[field];
      if (expected !== undefined) {
        const fullOutcome = outcome(field, fullValue, expected);
        const abbreviatedOutcome = outcome(field, abbreviatedValue, expected);
        const accuracy = fields[field].accuracy;
        accuracy.labelled++;
        if (fullOutcome === "correct") accuracy.fullCorrect++;
        if (abbreviatedOutcome === "correct") accuracy.abbreviatedCorrect++;
        if (fullOutcome === "correct" && abbreviatedOutcome !== "correct") {
          accuracy.correctAnswersLost.push(pair.id);
        }
        if (fullOutcome === "wrong" && abbreviatedOutcome === "correct") {
          accuracy.mistakesCorrected.push(pair.id);
        }
        detail.labelled = {
          full: fullOutcome,
          abbreviated: abbreviatedOutcome,
        };
      }
      details[field] = detail;
    }

    pairDetails.push({
      id: pair.id,
      sourceTagsPreserved:
        canonical(full.sourceTags) === canonical(pair.full.sourceTags) &&
        canonical(abbreviated.sourceTags) ===
          canonical(pair.abbreviated.sourceTags),
      fields: details,
    });
  }

  return {
    pairs: pairs.length,
    validationBasis: "supplied-pairs-only",
    realAccuracyClaimed: false,
    fields,
    pairDetails,
  };
}

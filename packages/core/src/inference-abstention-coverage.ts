import type { Category, IndexEntry, Task } from "./index-entry.ts";
import { inferFields } from "./infer-fields.ts";

export type FieldReview<T> =
  | { status: "known"; value: T }
  | { status: "insufficient-evidence" }
  | { status: "unreviewed" };

export type InferenceAbstentionExample = {
  entry: IndexEntry;
  category?: FieldReview<Category>;
  tasks?: FieldReview<readonly Task[]>;
  useCases?: FieldReview<readonly string[]>;
};

export type InferenceAbstentionFieldReport = {
  total: number;
  stated: number;
  unreviewed: number;
  eligible: number;
  correct: number;
  wrong: number;
  missedKnown: number;
  correctAbstentions: number;
  answeredWithoutEvidence: number;
  emptyTotal: number;
  answeredTotal: number;
  missedKnownIds: string[];
  coverage: { answered: number; eligible: number; rate: number | null };
  accuracy: { correct: number; total: number; rate: number | null };
};

export type InferenceAbstentionReport = {
  category: InferenceAbstentionFieldReport;
  tasks: InferenceAbstentionFieldReport;
  useCases: InferenceAbstentionFieldReport;
};

const FIELDS = ["category", "tasks", "useCases"] as const;

function emptyFieldReport(): InferenceAbstentionFieldReport {
  return {
    total: 0,
    stated: 0,
    unreviewed: 0,
    eligible: 0,
    correct: 0,
    wrong: 0,
    missedKnown: 0,
    correctAbstentions: 0,
    answeredWithoutEvidence: 0,
    emptyTotal: 0,
    answeredTotal: 0,
    missedKnownIds: [],
    coverage: { answered: 0, eligible: 0, rate: null },
    accuracy: { correct: 0, total: 0, rate: null },
  };
}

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

function sameValue(actual: unknown, expected: unknown): boolean {
  if (Array.isArray(actual) && Array.isArray(expected)) {
    if (actual.length !== expected.length) return false;
    const actualValues = actual.map(canonical).sort();
    const expectedValues = expected.map(canonical).sort();
    return actualValues.every(
      (value, index) => value === expectedValues[index],
    );
  }
  return actual === expected;
}

function checkReview(
  review: FieldReview<unknown> | undefined,
  field: (typeof FIELDS)[number],
): FieldReview<unknown> | undefined {
  if (review === undefined) return undefined;
  if (typeof review !== "object" || review === null) {
    throw new TypeError(`${field} review must be an object`);
  }
  const record = review as { status?: unknown; value?: unknown };
  if (
    record.status === "unreviewed" ||
    record.status === "insufficient-evidence"
  ) {
    return review;
  }
  if (record.status === "known") {
    if (!Object.hasOwn(record, "value") || record.value === undefined) {
      throw new TypeError(`${field} known review requires a value`);
    }
    return review;
  }
  throw new TypeError(`${field} review has invalid status`);
}

function finalize(fieldReport: InferenceAbstentionFieldReport): void {
  fieldReport.emptyTotal =
    fieldReport.missedKnown + fieldReport.correctAbstentions;
  fieldReport.answeredTotal =
    fieldReport.correct +
    fieldReport.wrong +
    fieldReport.answeredWithoutEvidence;
  fieldReport.eligible = fieldReport.emptyTotal + fieldReport.answeredTotal;
  const correctTotal = fieldReport.correct + fieldReport.correctAbstentions;
  fieldReport.coverage = {
    answered: fieldReport.answeredTotal,
    eligible: fieldReport.eligible,
    rate:
      fieldReport.eligible === 0
        ? null
        : fieldReport.answeredTotal / fieldReport.eligible,
  };
  fieldReport.accuracy = {
    correct: correctTotal,
    total: fieldReport.eligible,
    rate:
      fieldReport.eligible === 0 ? null : correctTotal / fieldReport.eligible,
  };
}

/**
 * Report field-by-field when inferFields leaves a value empty on supplied
 * hand-labelled examples. Separates missed known answers (recording listing
 * ids) from correct abstentions where a reviewer found insufficient evidence,
 * excludes unreviewed fields from accuracy denominators, and counts already
 * stated values separately. Preserves original labels and never emits
 * descriptions. Measures supplied examples only and makes no empirical claims.
 */
export function reportInferenceAbstentionCoverage(
  examples: readonly InferenceAbstentionExample[],
): InferenceAbstentionReport {
  const report: InferenceAbstentionReport = {
    category: emptyFieldReport(),
    tasks: emptyFieldReport(),
    useCases: emptyFieldReport(),
  };

  for (const example of examples) {
    const id = example.entry?.id;
    if (typeof id !== "string" || id.trim().length === 0) {
      throw new TypeError("entry.id must be a non-empty string");
    }

    const inferred = inferFields(structuredClone(example.entry));

    for (const field of FIELDS) {
      const fieldReport = report[field];
      const review = checkReview(example[field], field);
      fieldReport.total++;

      if (example.entry[field]?.origin === "stated") {
        fieldReport.stated++;
        continue;
      }

      if (review === undefined || review.status === "unreviewed") {
        fieldReport.unreviewed++;
        continue;
      }

      const actual = inferred[field]?.value;
      if (review.status === "insufficient-evidence") {
        if (actual === undefined) fieldReport.correctAbstentions++;
        else fieldReport.answeredWithoutEvidence++;
        continue;
      }

      if (actual === undefined) {
        fieldReport.missedKnown++;
        fieldReport.missedKnownIds.push(id);
      } else if (sameValue(actual, review.value)) {
        fieldReport.correct++;
      } else {
        fieldReport.wrong++;
      }
    }
  }

  for (const field of FIELDS) finalize(report[field]);
  return report;
}

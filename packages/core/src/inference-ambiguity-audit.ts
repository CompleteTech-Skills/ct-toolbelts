import type { Category, IndexEntry, Task } from "./index-entry.ts";
import { inferFields } from "./infer-fields.ts";

export type InferenceAmbiguityExample = {
  entry: IndexEntry;
  category?: Category;
  tasks?: readonly Task[];
  useCases?: readonly string[];
};

export type AmbiguityBucket = {
  count: number;
  exampleIds: string[];
};

export type InferenceAmbiguityFieldReport = {
  missingReference: AmbiguityBucket;
  alreadyStated: AmbiguityBucket;
  inferredAnswer: AmbiguityBucket & {
    correct: AmbiguityBucket;
    wrong: AmbiguityBucket;
  };
  abstention: AmbiguityBucket;
  labelled: number;
  inferenceCohort: number;
  coverage: { returned: number; labelled: number };
};

export type InferenceAmbiguityReport = {
  category: InferenceAmbiguityFieldReport;
  tasks: InferenceAmbiguityFieldReport;
  useCases: InferenceAmbiguityFieldReport;
};

function emptyBucket(): AmbiguityBucket {
  return { count: 0, exampleIds: [] };
}

function emptyFieldReport(): InferenceAmbiguityFieldReport {
  return {
    missingReference: emptyBucket(),
    alreadyStated: emptyBucket(),
    inferredAnswer: {
      ...emptyBucket(),
      correct: emptyBucket(),
      wrong: emptyBucket(),
    },
    abstention: emptyBucket(),
    labelled: 0,
    inferenceCohort: 0,
    coverage: { returned: 0, labelled: 0 },
  };
}

function record(bucket: AmbiguityBucket, exampleId: string): void {
  bucket.count++;
  bucket.exampleIds.push(exampleId);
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

/**
 * Summarize supplied labelled examples by whether each rule has a reference,
 * the entry already states the field, inference returns a value, or inference
 * abstains. Coverage follows measureInference: returned predictions divided by
 * the labelled inference cohort, with wrong answers counted as returned.
 */
export function auditInferenceAmbiguity(
  examples: readonly InferenceAmbiguityExample[],
): InferenceAmbiguityReport {
  const report: InferenceAmbiguityReport = {
    category: emptyFieldReport(),
    tasks: emptyFieldReport(),
    useCases: emptyFieldReport(),
  };

  for (const example of examples) {
    const input: IndexEntry = { ...example.entry };
    delete input.category;
    delete input.tasks;
    delete input.useCases;
    const inferred = inferFields(input);

    for (const field of ["category", "tasks", "useCases"] as const) {
      const fieldReport = report[field];
      const expected = example[field];
      if (expected === undefined) {
        record(fieldReport.missingReference, example.entry.id);
        continue;
      }

      fieldReport.labelled++;
      if (example.entry[field]?.origin === "stated") {
        record(fieldReport.alreadyStated, example.entry.id);
        continue;
      }

      fieldReport.inferenceCohort++;
      fieldReport.coverage.labelled++;
      const prediction = inferred[field]?.value;
      if (prediction === undefined) {
        record(fieldReport.abstention, example.entry.id);
        continue;
      }

      fieldReport.coverage.returned++;
      record(fieldReport.inferredAnswer, example.entry.id);
      record(
        sameValue(prediction, expected)
          ? fieldReport.inferredAnswer.correct
          : fieldReport.inferredAnswer.wrong,
        example.entry.id,
      );
    }
  }

  return report;
}

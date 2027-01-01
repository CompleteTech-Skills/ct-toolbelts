import type { Category, IndexEntry, Task } from "./index-entry.ts";
import { inferFields, measureInference } from "./infer-fields.ts";

export const EXAMPLE_EFFECT_FIELDS = ["category", "tasks", "useCases"] as const;
export type ExampleEffectField = (typeof EXAMPLE_EFFECT_FIELDS)[number];

export type EmbeddedExampleKind =
  "quoted-filename" | "sample-command" | "cross-category-phrase" | "other";

export type FieldOutcome = "correct" | "wrong" | "empty";

export type QuotedExamplePair = {
  baseline: IndexEntry;
  withExample: IndexEntry;
  exampleKind?: EmbeddedExampleKind;
  category?: Category;
  tasks?: Task[];
  useCases?: string[];
};

export type FieldAccuracySummary = {
  correct: number;
  wrong: number;
  empty: number;
  accuracy: number | null;
};

export type FieldTransitions = {
  correctToWrong: string[];
  correctToEmpty: string[];
  wrongToCorrect: string[];
  emptyToCorrect: string[];
  emptyToWrong: string[];
  wrongToEmpty: string[];
  correctToCorrect: string[];
  wrongToWrong: string[];
  emptyToEmpty: string[];
};

export type ExampleEffectFieldReport = {
  labelled: number;
  missingReference: number;
  statedExcluded: number;
  statedPreservedIds: string[];
  baseline: FieldAccuracySummary;
  withExample: FieldAccuracySummary;
  accuracyDelta: number | null;
  becameWrong: string[];
  becameEmpty: string[];
  improved: string[];
  unchanged: string[];
  transitions: FieldTransitions;
};

export type ExampleEffectPairFieldDetail = {
  outcome: "excluded-missing-reference" | "excluded-stated" | "compared";
  baselineOutcome?: FieldOutcome;
  withExampleOutcome?: FieldOutcome;
  baselineValue?: unknown;
  withExampleValue?: unknown;
  baselineStatedPreserved: boolean;
  withExampleStatedPreserved: boolean;
};

export type ExampleEffectPairDetail = {
  id: string;
  exampleKind: EmbeddedExampleKind;
  fields: Record<ExampleEffectField, ExampleEffectPairFieldDetail>;
};

export type InferenceExampleEffectsReport = {
  pairedEntries: number;
  validationBasis: "synthetic-or-supplied-pairs-only";
  realAccuracyClaimed: false;
  fields: Record<ExampleEffectField, ExampleEffectFieldReport>;
  pairs: ExampleEffectPairDetail[];
};

function emptyTransitions(): FieldTransitions {
  return {
    correctToWrong: [],
    correctToEmpty: [],
    wrongToCorrect: [],
    emptyToCorrect: [],
    emptyToWrong: [],
    wrongToEmpty: [],
    correctToCorrect: [],
    wrongToWrong: [],
    emptyToEmpty: [],
  };
}

function emptyFieldReport(): ExampleEffectFieldReport {
  return {
    labelled: 0,
    missingReference: 0,
    statedExcluded: 0,
    statedPreservedIds: [],
    baseline: { correct: 0, wrong: 0, empty: 0, accuracy: null },
    withExample: { correct: 0, wrong: 0, empty: 0, accuracy: null },
    accuracyDelta: null,
    becameWrong: [],
    becameEmpty: [],
    improved: [],
    unchanged: [],
    transitions: emptyTransitions(),
  };
}

function outcomeFromMeasure(
  entry: IndexEntry,
  field: ExampleEffectField,
  expected: Category | Task[] | string[],
): FieldOutcome {
  const measured = measureInference([
    {
      entry,
      ...(field === "category"
        ? { category: expected as Category }
        : field === "tasks"
          ? { tasks: expected as Task[] }
          : { useCases: expected as string[] }),
    },
  ])[field];
  if (measured.correct === 1) return "correct";
  if (measured.wrong === 1) return "wrong";
  return "empty";
}

function transitionList(
  transitions: FieldTransitions,
  from: FieldOutcome,
  to: FieldOutcome,
): string[] {
  if (from === "correct") {
    if (to === "correct") return transitions.correctToCorrect;
    if (to === "wrong") return transitions.correctToWrong;
    return transitions.correctToEmpty;
  }
  if (from === "wrong") {
    if (to === "correct") return transitions.wrongToCorrect;
    if (to === "wrong") return transitions.wrongToWrong;
    return transitions.wrongToEmpty;
  }
  if (to === "correct") return transitions.emptyToCorrect;
  if (to === "wrong") return transitions.emptyToWrong;
  return transitions.emptyToEmpty;
}

function statedPreserved(
  original: IndexEntry,
  inferred: IndexEntry,
  field: ExampleEffectField,
): boolean {
  const before = original[field];
  if (before?.origin !== "stated") return true;
  const after = inferred[field];
  return (
    after?.origin === "stated" &&
    JSON.stringify(after.value) === JSON.stringify(before.value)
  );
}

function validatePair(pair: QuotedExamplePair, seenIds: Set<string>): string {
  const baselineId = pair.baseline?.id;
  const withExampleId = pair.withExample?.id;
  if (typeof baselineId !== "string" || baselineId.trim().length === 0) {
    throw new TypeError("baseline.id must be a non-empty string");
  }
  if (typeof withExampleId !== "string" || withExampleId.trim().length === 0) {
    throw new TypeError("withExample.id must be a non-empty string");
  }
  if (baselineId !== withExampleId) {
    throw new TypeError(
      `paired entry id mismatch: ${baselineId} !== ${withExampleId}`,
    );
  }
  if (seenIds.has(baselineId)) {
    throw new TypeError(`duplicate paired entry id: ${baselineId}`);
  }
  seenIds.add(baselineId);
  return baselineId;
}

function finalizeField(report: ExampleEffectFieldReport): void {
  const denominator = report.labelled;
  if (denominator > 0) {
    report.baseline.accuracy = report.baseline.correct / denominator;
    report.withExample.accuracy = report.withExample.correct / denominator;
    report.accuracyDelta =
      report.withExample.accuracy - report.baseline.accuracy;
  }
}

/**
 * Measure how embedded examples in listing descriptions affect existing
 * rule-based field inference compared to paired descriptions without them.
 *
 * Uses existing `inferFields` and `measureInference` without altering
 * taxonomy or rules, excludes missing reference labels from accuracy
 * denominators, keeps stated fields intact, and does not claim real accuracy.
 */
export function measureInferenceExampleEffects(
  pairs: readonly QuotedExamplePair[],
): InferenceExampleEffectsReport {
  const fields: Record<ExampleEffectField, ExampleEffectFieldReport> = {
    category: emptyFieldReport(),
    tasks: emptyFieldReport(),
    useCases: emptyFieldReport(),
  };
  const seenIds = new Set<string>();
  const details: ExampleEffectPairDetail[] = [];

  for (const pair of pairs) {
    const id = validatePair(pair, seenIds);
    const baselineCopy = structuredClone(pair.baseline);
    const withExampleCopy = structuredClone(pair.withExample);
    const baselineInferred = inferFields(baselineCopy);
    const withExampleInferred = inferFields(withExampleCopy);

    const fieldDetails = {} as Record<
      ExampleEffectField,
      ExampleEffectPairFieldDetail
    >;

    for (const field of EXAMPLE_EFFECT_FIELDS) {
      const report = fields[field];
      const expected = pair[field];
      const baselineStated = pair.baseline[field]?.origin === "stated";
      const withExampleStated = pair.withExample[field]?.origin === "stated";
      const baselineStatedPreserved = statedPreserved(
        pair.baseline,
        baselineInferred,
        field,
      );
      const withExampleStatedPreserved = statedPreserved(
        pair.withExample,
        withExampleInferred,
        field,
      );

      if (baselineStated || withExampleStated) {
        report.statedExcluded += 1;
        if (baselineStatedPreserved && withExampleStatedPreserved) {
          report.statedPreservedIds.push(id);
        }
        fieldDetails[field] = {
          outcome: "excluded-stated",
          baselineValue: baselineInferred[field]?.value,
          withExampleValue: withExampleInferred[field]?.value,
          baselineStatedPreserved,
          withExampleStatedPreserved,
        };
        continue;
      }

      if (expected === undefined) {
        report.missingReference += 1;
        fieldDetails[field] = {
          outcome: "excluded-missing-reference",
          baselineValue: baselineInferred[field]?.value,
          withExampleValue: withExampleInferred[field]?.value,
          baselineStatedPreserved,
          withExampleStatedPreserved,
        };
        continue;
      }

      const baselineOutcome = outcomeFromMeasure(baselineCopy, field, expected);
      const withExampleOutcome = outcomeFromMeasure(
        withExampleCopy,
        field,
        expected,
      );

      report.labelled += 1;
      report.baseline[baselineOutcome] += 1;
      report.withExample[withExampleOutcome] += 1;
      transitionList(
        report.transitions,
        baselineOutcome,
        withExampleOutcome,
      ).push(id);

      if (baselineOutcome === "correct" && withExampleOutcome === "wrong") {
        report.becameWrong.push(id);
      } else if (
        baselineOutcome === "correct" &&
        withExampleOutcome === "empty"
      ) {
        report.becameEmpty.push(id);
      } else if (
        baselineOutcome !== "correct" &&
        withExampleOutcome === "correct"
      ) {
        report.improved.push(id);
      } else if (baselineOutcome === withExampleOutcome) {
        report.unchanged.push(id);
      }

      fieldDetails[field] = {
        outcome: "compared",
        baselineOutcome,
        withExampleOutcome,
        baselineValue: baselineInferred[field]?.value,
        withExampleValue: withExampleInferred[field]?.value,
        baselineStatedPreserved,
        withExampleStatedPreserved,
      };
    }

    details.push({
      id,
      exampleKind: pair.exampleKind ?? "other",
      fields: fieldDetails,
    });
  }

  for (const field of EXAMPLE_EFFECT_FIELDS) {
    finalizeField(fields[field]);
  }

  return {
    pairedEntries: pairs.length,
    validationBasis: "synthetic-or-supplied-pairs-only",
    realAccuracyClaimed: false,
    fields,
    pairs: details,
  };
}

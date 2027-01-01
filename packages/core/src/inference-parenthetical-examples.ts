import type { IndexEntry } from "./index-entry.ts";
import { inferFields } from "./infer-fields.ts";

export const PARENTHETICAL_EXAMPLE_FIELDS = [
  "tasks",
  "category",
  "useCases",
] as const;
export type ParentheticalExampleField =
  (typeof PARENTHETICAL_EXAMPLE_FIELDS)[number];

export type ParentheticalExamplePair = {
  id: string;
  baseline: IndexEntry;
  withParenthetical: IndexEntry;
};

export type InferredField = {
  value: unknown;
  origin: "stated" | "worked-out";
} | null;

export type ParentheticalExamplePairResult = {
  id: string;
  fields: Record<
    ParentheticalExampleField,
    {
      baseline: InferredField;
      withParenthetical: InferredField;
      changed: boolean;
    }
  >;
  changedFields: ParentheticalExampleField[];
};

export type ParentheticalExampleReport = {
  validationBasis: "synthetic-paired-descriptions-only";
  handLabelAccuracyIncluded: false;
  inferenceRulesChanged: false;
  pairs: ParentheticalExamplePairResult[];
};

function inferredField(
  entry: IndexEntry,
  field: ParentheticalExampleField,
): InferredField {
  const marked = entry[field];
  return marked
    ? { value: structuredClone(marked.value), origin: marked.origin }
    : null;
}

function sameValue(a: InferredField, b: InferredField): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Compare existing rule-based inference for descriptions with and without a parenthetical. */
export function analyzeParentheticalExamples(
  pairs: readonly ParentheticalExamplePair[],
): ParentheticalExampleReport {
  const seen = new Set<string>();
  const results = pairs.map((pair) => {
    if (!pair || typeof pair.id !== "string" || pair.id.trim() === "") {
      throw new TypeError("pair.id must be a non-empty string");
    }
    if (seen.has(pair.id)) throw new TypeError(`duplicate pair id: ${pair.id}`);
    seen.add(pair.id);
    if (pair.baseline?.id !== pair.withParenthetical?.id) {
      throw new TypeError(`paired entry id mismatch: ${pair.id}`);
    }
    const baseline = inferFields(structuredClone(pair.baseline));
    const withParenthetical = inferFields(
      structuredClone(pair.withParenthetical),
    );
    const fields = {} as ParentheticalExamplePairResult["fields"];
    const changedFields: ParentheticalExampleField[] = [];
    for (const field of PARENTHETICAL_EXAMPLE_FIELDS) {
      const before = inferredField(baseline, field);
      const after = inferredField(withParenthetical, field);
      const changed = !sameValue(before, after);
      fields[field] = { baseline: before, withParenthetical: after, changed };
      if (changed) changedFields.push(field);
    }
    return { id: pair.id, fields, changedFields };
  });
  return {
    validationBasis: "synthetic-paired-descriptions-only",
    handLabelAccuracyIncluded: false,
    inferenceRulesChanged: false,
    pairs: results,
  };
}

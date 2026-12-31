import type { Category, IndexEntry, Task } from "./index-entry.ts";
import { measureInference } from "./infer-fields.ts";

export type JointAccuracyExample = {
  entry: IndexEntry;
  category?: Category;
  tasks?: Task[];
  useCases?: string[];
};

export type JointAccuracyField = "category" | "tasks" | "useCases";

export type JointAccuracyRow = {
  id: string;
  eligibleFields: JointAccuracyField[];
  eligibleFieldCount: number;
  outcome:
    "exact" | "wrong-prediction" | "only-abstentions" | "no-eligible-fields";
  wrongFields: JointAccuracyField[];
  abstainedFields: JointAccuracyField[];
};

export type InferenceJointAccuracy = {
  totals: {
    rows: number;
    eligibleRows: number;
    exactRows: number;
    wrongPredictionRows: number;
    onlyAbstentionRows: number;
    zeroEligibleRows: number;
    eligibleFields: number;
    correctFields: number;
    wrongFields: number;
    abstainedFields: number;
  };
  fieldMetrics: ReturnType<typeof measureInference>;
  rows: JointAccuracyRow[];
  failureCombinations: { fields: JointAccuracyField[]; count: number }[];
};

const fields = ["category", "tasks", "useCases"] as const;

function emptyMetrics(): ReturnType<typeof measureInference> {
  return {
    category: { correct: 0, wrong: 0, leftEmpty: 0, unlabelled: 0 },
    tasks: { correct: 0, wrong: 0, leftEmpty: 0, unlabelled: 0 },
    useCases: { correct: 0, wrong: 0, leftEmpty: 0, unlabelled: 0 },
  };
}

/**
 * Measures complete agreement across each listing's labelled, non-stated fields.
 * Field outcomes use measureInference's exact comparison rules.
 */
export function measureInferenceJointAccuracy(
  examples: readonly JointAccuracyExample[],
): InferenceJointAccuracy {
  const fieldExamples: JointAccuracyExample[] = examples.map((example) => {
    const eligible: JointAccuracyExample = { ...example };
    for (const field of fields) {
      if (example.entry[field]?.origin === "stated") delete eligible[field];
    }
    return eligible;
  });

  const fieldMetrics =
    examples.length === 0 ? emptyMetrics() : measureInference(fieldExamples);
  const totals = {
    rows: examples.length,
    eligibleRows: 0,
    exactRows: 0,
    wrongPredictionRows: 0,
    onlyAbstentionRows: 0,
    zeroEligibleRows: 0,
    eligibleFields: 0,
    correctFields: 0,
    wrongFields: 0,
    abstainedFields: 0,
  };
  const rows: JointAccuracyRow[] = examples.map((example, index) => {
    const metrics = measureInference([fieldExamples[index]!]);
    const eligibleFields = fields.filter(
      (field) =>
        example[field] !== undefined &&
        example.entry[field]?.origin !== "stated",
    );
    const wrongFields = eligibleFields.filter(
      (field) => metrics[field].wrong > 0,
    );
    const abstainedFields = eligibleFields.filter(
      (field) => metrics[field].leftEmpty > 0,
    );
    const outcome: JointAccuracyRow["outcome"] =
      eligibleFields.length === 0
        ? "no-eligible-fields"
        : wrongFields.length > 0
          ? "wrong-prediction"
          : abstainedFields.length > 0
            ? "only-abstentions"
            : "exact";

    totals.eligibleFields += eligibleFields.length;
    totals.correctFields +=
      eligibleFields.length - wrongFields.length - abstainedFields.length;
    totals.wrongFields += wrongFields.length;
    totals.abstainedFields += abstainedFields.length;
    if (eligibleFields.length === 0) totals.zeroEligibleRows++;
    else totals.eligibleRows++;
    if (outcome === "exact") totals.exactRows++;
    else if (outcome === "wrong-prediction") totals.wrongPredictionRows++;
    else if (outcome === "only-abstentions") totals.onlyAbstentionRows++;

    return {
      id: example.entry.id,
      eligibleFields: [...eligibleFields],
      eligibleFieldCount: eligibleFields.length,
      outcome,
      wrongFields: [...wrongFields],
      abstainedFields: [...abstainedFields],
    };
  });

  const counts = new Map<string, number>();
  for (const row of rows) {
    const failed = fields.filter(
      (field) =>
        row.wrongFields.includes(field) || row.abstainedFields.includes(field),
    );
    if (failed.length === 0) continue;
    const key = JSON.stringify(failed);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  return {
    totals,
    fieldMetrics,
    rows,
    failureCombinations: [...counts]
      .map(([key, count]) => ({
        fields: JSON.parse(key) as JointAccuracyField[],
        count,
      }))
      .sort(
        (a, b) =>
          b.count - a.count ||
          a.fields.length - b.fields.length ||
          JSON.stringify(a.fields).localeCompare(JSON.stringify(b.fields)),
      ),
  };
}

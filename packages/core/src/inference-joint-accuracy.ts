import type { Category, IndexEntry, Task } from "./index-entry.ts";
import { measureInference } from "./infer-fields.ts";

export type JointAccuracyExample = {
  entry: IndexEntry;
  category?: Category;
  tasks?: Task[];
  useCases?: string[];
};

export type JointAccuracyField = "category" | "tasks" | "useCases";

type FailureCombination = { fields: JointAccuracyField[]; count: number };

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
  failureCombinations: FailureCombination[];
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
  const fieldMetrics = emptyMetrics();
  const combinations = new Map<string, FailureCombination>();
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
  const rows: JointAccuracyRow[] = examples.map((example) => {
    const eligible = { ...example };
    for (const field of fields) {
      if (eligible.entry[field]?.origin === "stated") delete eligible[field];
    }

    const metrics = measureInference([eligible]);
    const eligibleFields: JointAccuracyField[] = [];
    const wrongFields: JointAccuracyField[] = [];
    const abstainedFields: JointAccuracyField[] = [];
    const failed: JointAccuracyField[] = [];
    for (const field of fields) {
      const { correct, wrong, leftEmpty, unlabelled } = metrics[field];
      const aggregate = fieldMetrics[field];
      aggregate.correct += correct;
      aggregate.wrong += wrong;
      aggregate.leftEmpty += leftEmpty;
      aggregate.unlabelled += unlabelled;

      if (unlabelled) continue;
      eligibleFields.push(field);
      if (wrong) wrongFields.push(field);
      if (leftEmpty) abstainedFields.push(field);
      if (wrong || leftEmpty) failed.push(field);
    }

    if (failed.length > 0) {
      const key = failed.join(",");
      const existing = combinations.get(key);
      if (existing) existing.count++;
      else combinations.set(key, { fields: failed, count: 1 });
    }

    const outcome: JointAccuracyRow["outcome"] =
      eligibleFields.length === 0
        ? "no-eligible-fields"
        : wrongFields.length > 0
          ? "wrong-prediction"
          : abstainedFields.length > 0
            ? "only-abstentions"
            : "exact";

    totals.eligibleFields += eligibleFields.length;
    totals.correctFields += eligibleFields.length - failed.length;
    totals.wrongFields += wrongFields.length;
    totals.abstainedFields += abstainedFields.length;
    if (eligibleFields.length === 0) totals.zeroEligibleRows++;
    else totals.eligibleRows++;
    if (outcome === "exact") totals.exactRows++;
    else if (outcome === "wrong-prediction") totals.wrongPredictionRows++;
    else if (outcome === "only-abstentions") totals.onlyAbstentionRows++;

    return {
      id: eligible.entry.id,
      eligibleFields,
      eligibleFieldCount: eligibleFields.length,
      outcome,
      wrongFields,
      abstainedFields,
    };
  });

  return {
    totals,
    fieldMetrics,
    rows,
    failureCombinations: [...combinations]
      .sort(
        ([keyA, a], [keyB, b]) =>
          b.count - a.count ||
          a.fields.length - b.fields.length ||
          (keyA < keyB ? -1 : keyA > keyB ? 1 : 0),
      )
      .map(([, combination]) => combination),
  };
}

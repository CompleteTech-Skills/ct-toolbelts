import type { Category, IndexEntry, Task } from "./index-entry.ts";
import { measureInference } from "./infer-fields.ts";

export type IdenticalLabelExample = {
  entry: IndexEntry;
  category?: Category;
  tasks?: Task[];
  useCases?: string[];
};

export type FieldAccuracy = {
  correct: number;
  wrong: number;
  leftEmpty: number;
  unlabelled: number;
};

export type InferenceAccuracyCounts = {
  category: FieldAccuracy;
  tasks: FieldAccuracy;
  useCases: FieldAccuracy;
};

export type ExpectedLabels = {
  category?: Category;
  tasks?: Task[];
  useCases?: string[];
};

export type ConflictingLabelVariant = {
  expected: ExpectedLabels;
  count: number;
};

export type ConflictingLabelGroup = {
  id: string;
  name: string;
  version?: string;
  rowCount: number;
  distinctLabelCount: number;
  labels: ConflictingLabelVariant[];
};

export type IdenticalLabelWeightReport = {
  rows: InferenceAccuracyCounts;
  distinct: InferenceAccuracyCounts;
  totalRows: number;
  distinctInputs: number;
  distinctExamples: number;
  duplicateRows: number;
  conflictingInputs: number;
  conflictingRows: number;
  conflicts: ConflictingLabelGroup[];
};

type LabelBucket = {
  example: IdenticalLabelExample;
  expected: ExpectedLabels;
  count: number;
};

type InputGroup = {
  entry: IndexEntry;
  labels: Map<string, LabelBucket>;
  rowCount: number;
};

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function canonicalize(value: unknown): string {
  if (value === undefined) return "undefined";
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalize(item)).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => compareCodeUnits(a, b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalize(item)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

function inputOf(entry: IndexEntry): Record<string, unknown> {
  const input: Record<string, unknown> = { ...entry };
  delete input.category;
  delete input.tasks;
  delete input.useCases;
  return input;
}

function cloneExpected(example: IdenticalLabelExample): ExpectedLabels {
  const expected: ExpectedLabels = {};
  if (example.category !== undefined) expected.category = example.category;
  if (example.tasks !== undefined) {
    expected.tasks = example.tasks.map((task) => ({
      verb: task.verb,
      object: task.object,
    }));
  }
  if (example.useCases !== undefined) {
    expected.useCases = [...example.useCases];
  }
  return expected;
}

/**
 * Compare row-level `measureInference` counts with counts computed over
 * distinct identical labelled examples.
 *
 * Repeats are grouped by stable entry identity (`entry.id`) and canonical
 * input fields (excluding `category`, `tasks`, and `useCases`, which
 * `measureInference` strips before calling `inferFields`), independent of
 * object key order. Genuinely changed versions and distinct entry IDs with the
 * same name remain separate. Inputs with conflicting expected labels are
 * excluded from `distinct` and reported in `conflicts` so no answer is
 * silently chosen.
 *
 * Operates strictly offline on caller-supplied examples and makes no empirical
 * accuracy claim.
 */
export function measureInferenceIdenticalLabelWeight(
  examples: readonly IdenticalLabelExample[],
): IdenticalLabelWeightReport {
  const groups = new Map<string, InputGroup>();

  for (const example of examples) {
    const id = example.entry?.id;
    if (typeof id !== "string" || id.trim().length === 0) {
      throw new TypeError("entry.id must be a non-empty string");
    }

    const inputKey = canonicalize(inputOf(example.entry));
    const expected = cloneExpected(example);
    const expectedKey = canonicalize(expected);

    let group = groups.get(inputKey);
    if (!group) {
      group = {
        entry: example.entry,
        labels: new Map<string, LabelBucket>(),
        rowCount: 0,
      };
      groups.set(inputKey, group);
    }
    group.rowCount++;

    const bucket = group.labels.get(expectedKey);
    if (bucket) {
      bucket.count++;
    } else {
      group.labels.set(expectedKey, { example, expected, count: 1 });
    }
  }

  const distinctExamples: IdenticalLabelExample[] = [];
  const conflicts: ConflictingLabelGroup[] = [];
  let conflictingRows = 0;

  const sortedInputKeys = [...groups.keys()].sort(compareCodeUnits);
  for (const inputKey of sortedInputKeys) {
    const group = groups.get(inputKey)!;
    if (group.labels.size === 1) {
      const only = group.labels.values().next().value as LabelBucket;
      distinctExamples.push(only.example);
    } else {
      conflictingRows += group.rowCount;
      const sortedLabelKeys = [...group.labels.keys()].sort(compareCodeUnits);
      const conflict: ConflictingLabelGroup = {
        id: group.entry.id,
        name: group.entry.name,
        ...(group.entry.version !== undefined
          ? { version: group.entry.version }
          : {}),
        rowCount: group.rowCount,
        distinctLabelCount: group.labels.size,
        labels: sortedLabelKeys.map((labelKey) => {
          const bucket = group.labels.get(labelKey)!;
          return {
            expected: bucket.expected,
            count: bucket.count,
          };
        }),
      };
      conflicts.push(conflict);
    }
  }

  const totalRows = examples.length;
  const distinctCount = distinctExamples.length;
  const duplicateRows = totalRows - distinctCount - conflictingRows;

  return {
    rows: measureInference(examples),
    distinct: measureInference(distinctExamples),
    totalRows,
    distinctInputs: groups.size,
    distinctExamples: distinctCount,
    duplicateRows,
    conflictingInputs: conflicts.length,
    conflictingRows,
    conflicts,
  };
}

import type { Category, IndexEntry, Task } from "./index-entry.ts";
import { inferFields } from "./infer-fields.ts";

export type LabelledEntryRevision = {
  entry: IndexEntry;
  category?: Category;
  tasks?: readonly Task[];
  useCases?: readonly string[];
};

export type FieldOutcome = "correct" | "wrong" | "abstained";

export type FieldOutcomeCounts = {
  correct: number;
  wrong: number;
  abstained: number;
};

export type FieldTransitionCounts = {
  correctToCorrect: number;
  correctToWrong: number;
  correctToAbstained: number;
  wrongToCorrect: number;
  wrongToWrong: number;
  wrongToAbstained: number;
  abstainedToCorrect: number;
  abstainedToWrong: number;
  abstainedToAbstained: number;
};

export type FieldExcludedCounts = {
  missingReference: number;
  changedReference: number;
  becameStated: number;
  noLongerStated: number;
  stayedStated: number;
};

export type FieldVersionReport = {
  compared: number;
  correctLost: number;
  newCorrect: number;
  before: FieldOutcomeCounts;
  after: FieldOutcomeCounts;
  transitions: FieldTransitionCounts;
  excluded: FieldExcludedCounts;
};

export type VersionRegressionReport = {
  pairedEntries: number;
  unpaired: {
    missingBefore: string[];
    missingAfter: string[];
  };
  category: FieldVersionReport;
  tasks: FieldVersionReport;
  useCases: FieldVersionReport;
};

type InferenceField = "category" | "tasks" | "useCases";
type TransitionKey = keyof FieldTransitionCounts;

const fields: readonly InferenceField[] = ["category", "tasks", "useCases"];

function emptyFieldReport(): FieldVersionReport {
  return {
    compared: 0,
    correctLost: 0,
    newCorrect: 0,
    before: { correct: 0, wrong: 0, abstained: 0 },
    after: { correct: 0, wrong: 0, abstained: 0 },
    transitions: {
      correctToCorrect: 0,
      correctToWrong: 0,
      correctToAbstained: 0,
      wrongToCorrect: 0,
      wrongToWrong: 0,
      wrongToAbstained: 0,
      abstainedToCorrect: 0,
      abstainedToWrong: 0,
      abstainedToAbstained: 0,
    },
    excluded: {
      missingReference: 0,
      changedReference: 0,
      becameStated: 0,
      noLongerStated: 0,
      stayedStated: 0,
    },
  };
}

function sameValue(actual: unknown, expected: unknown): boolean {
  if (Array.isArray(actual) && Array.isArray(expected)) {
    if (actual.length !== expected.length) return false;
    const canonical = (value: unknown): string => {
      if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
      if (typeof value === "object" && value !== null)
        return `{${Object.entries(value)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
          .join(",")}}`;
      return JSON.stringify(value) ?? "undefined";
    };
    const right = expected.map(canonical).sort();
    return actual
      .map(canonical)
      .sort()
      .every((value, index) => value === right[index]);
  }
  return actual === expected;
}

function indexById(
  revisions: readonly LabelledEntryRevision[],
  side: "before" | "after",
): Map<string, LabelledEntryRevision> {
  const byId = new Map<string, LabelledEntryRevision>();
  for (const revision of revisions) {
    const id = revision.entry?.id;
    if (typeof id !== "string" || id.trim().length === 0) {
      throw new TypeError(`${side} entry.id must be a non-empty string`);
    }
    if (byId.has(id)) {
      throw new TypeError(`duplicate ${side} entry.id: ${id}`);
    }
    byId.set(id, revision);
  }
  return byId;
}

function classifyOutcome(
  inferred: IndexEntry,
  field: InferenceField,
  expected: unknown,
): FieldOutcome | "stated" {
  const marked = inferred[field];
  if (marked?.origin === "stated") return "stated";
  if (marked === undefined) return "abstained";
  return sameValue(marked.value, expected) ? "correct" : "wrong";
}

function transitionKey(from: FieldOutcome, to: FieldOutcome): TransitionKey {
  if (from === "correct") {
    if (to === "correct") return "correctToCorrect";
    if (to === "wrong") return "correctToWrong";
    return "correctToAbstained";
  }
  if (from === "wrong") {
    if (to === "correct") return "wrongToCorrect";
    if (to === "wrong") return "wrongToWrong";
    return "wrongToAbstained";
  }
  if (to === "correct") return "abstainedToCorrect";
  if (to === "wrong") return "abstainedToWrong";
  return "abstainedToAbstained";
}

function compareField(
  report: FieldVersionReport,
  beforeInferred: IndexEntry,
  afterInferred: IndexEntry,
  beforeExpected: unknown,
  afterExpected: unknown,
  field: InferenceField,
): void {
  if (beforeExpected === undefined || afterExpected === undefined) {
    report.excluded.missingReference++;
    return;
  }
  if (!sameValue(beforeExpected, afterExpected)) {
    report.excluded.changedReference++;
    return;
  }

  const beforeOutcome = classifyOutcome(beforeInferred, field, beforeExpected);
  const afterOutcome = classifyOutcome(afterInferred, field, afterExpected);

  if (beforeOutcome === "stated" && afterOutcome === "stated") {
    report.excluded.stayedStated++;
    return;
  }
  if (beforeOutcome !== "stated" && afterOutcome === "stated") {
    report.excluded.becameStated++;
    return;
  }
  if (beforeOutcome === "stated" && afterOutcome !== "stated") {
    report.excluded.noLongerStated++;
    return;
  }

  const from = beforeOutcome as FieldOutcome;
  const to = afterOutcome as FieldOutcome;
  report.compared++;
  report.before[from]++;
  report.after[to]++;
  report.transitions[transitionKey(from, to)]++;
  if (from === "correct" && to !== "correct") report.correctLost++;
  if (from !== "correct" && to === "correct") report.newCorrect++;
}

export function measureInferenceVersionRegressions(
  before: readonly LabelledEntryRevision[],
  after: readonly LabelledEntryRevision[],
): VersionRegressionReport {
  // Measures supplied synthetic or labelled revisions only; no listings are collected here.
  const beforeMap = indexById(before, "before");
  const afterMap = indexById(after, "after");
  const allIds = [...new Set([...beforeMap.keys(), ...afterMap.keys()])].sort(
    (a, b) => (a < b ? -1 : a > b ? 1 : 0),
  );

  const report: VersionRegressionReport = {
    pairedEntries: 0,
    unpaired: {
      missingBefore: [],
      missingAfter: [],
    },
    category: emptyFieldReport(),
    tasks: emptyFieldReport(),
    useCases: emptyFieldReport(),
  };

  for (const id of allIds) {
    const beforeRevision = beforeMap.get(id);
    const afterRevision = afterMap.get(id);
    if (!beforeRevision) {
      report.unpaired.missingBefore.push(id);
      continue;
    }
    if (!afterRevision) {
      report.unpaired.missingAfter.push(id);
      continue;
    }
    report.pairedEntries++;
    const beforeInferred = inferFields({ ...beforeRevision.entry });
    const afterInferred = inferFields({ ...afterRevision.entry });
    for (const field of fields) {
      compareField(
        report[field],
        beforeInferred,
        afterInferred,
        beforeRevision[field],
        afterRevision[field],
        field,
      );
    }
  }

  return report;
}

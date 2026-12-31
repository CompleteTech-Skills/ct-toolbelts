import type { Category, IndexEntry, Task } from "./index-entry.ts";
import { inferFields, measureInference, sameValue } from "./infer-fields.ts";

export type ListMarkerPair = {
  id: string;
  plain: IndexEntry;
  numbered: IndexEntry;
  category?: Category;
  tasks?: Task[];
  useCases?: string[];
};

export type ListMarkerOutcome = "correct" | "incorrect" | "abstained";
export type ListMarkerTransition = {
  fixture: string;
  from: ListMarkerOutcome;
  to: ListMarkerOutcome;
  changed: boolean;
  plainValue?: unknown;
  numberedValue?: unknown;
};

export type ListMarkerFieldReport = {
  labelled: number;
  correct: number;
  incorrect: number;
  abstained: number;
  transitions: ListMarkerTransition[];
};

export type ListMarkerAccuracyReport = {
  validationBasis: "explicitly-synthetic-fixtures-only";
  realAccuracyClaimed: false;
  pairCount: number;
  fields: Record<"category" | "tasks" | "useCases", ListMarkerFieldReport>;
  controls: {
    statedFieldsPreserved: string[];
    statedFieldsChanged: string[];
    provenancePreserved: string[];
    provenanceChanged: string[];
  };
};

const FIELDS = ["category", "tasks", "useCases"] as const;
type Field = (typeof FIELDS)[number];

function fieldOutcome(
  actual: unknown,
  expected: unknown,
  labelled: boolean,
): ListMarkerOutcome {
  if (actual === undefined) return "abstained";
  if (!labelled) return "incorrect";
  return sameValue(actual, expected) ? "correct" : "incorrect";
}

function value(entry: IndexEntry, field: Field): unknown {
  return entry[field]?.value;
}

function sameField(a: IndexEntry[Field], b: IndexEntry[Field]): boolean {
  return a?.origin === b?.origin && sameValue(a?.value, b?.value);
}

/** Measures paired synthetic descriptions with and without numbered markers. */
export function measureListMarkerAccuracy(
  pairs: readonly ListMarkerPair[],
): ListMarkerAccuracyReport {
  const ids = new Set<string>();
  const fields: ListMarkerAccuracyReport["fields"] = {
    category: {
      labelled: 0,
      correct: 0,
      incorrect: 0,
      abstained: 0,
      transitions: [],
    },
    tasks: {
      labelled: 0,
      correct: 0,
      incorrect: 0,
      abstained: 0,
      transitions: [],
    },
    useCases: {
      labelled: 0,
      correct: 0,
      incorrect: 0,
      abstained: 0,
      transitions: [],
    },
  };
  const statedFieldsPreserved: string[] = [];
  const statedFieldsChanged: string[] = [];
  const provenancePreserved: string[] = [];
  const provenanceChanged: string[] = [];

  for (const pair of pairs) {
    if (!pair.id.trim() || ids.has(pair.id))
      throw new TypeError("fixture IDs must be non-empty and unique");
    if (pair.plain.id !== pair.id || pair.numbered.id !== pair.id)
      throw new TypeError(`paired entry ID mismatch for ${pair.id}`);
    for (const field of FIELDS) {
      if (pair[field] === undefined)
        throw new TypeError(`missing hand label for ${pair.id}/${field}`);
    }
    ids.add(pair.id);

    const plainBefore = structuredClone(pair.plain);
    const numberedBefore = structuredClone(pair.numbered);
    const plainWithStatedFields = inferFields(structuredClone(pair.plain));
    const numberedWithStatedFields = inferFields(
      structuredClone(pair.numbered),
    );
    const plainInput = structuredClone(pair.plain);
    const numberedInput = structuredClone(pair.numbered);
    for (const field of FIELDS) {
      delete plainInput[field];
      delete numberedInput[field];
    }
    const plain = inferFields(plainInput);
    const numbered = inferFields(numberedInput);
    for (const field of FIELDS) {
      const expected = pair[field];
      const plainValue = value(plain, field);
      const numberedValue = value(numbered, field);
      const from = fieldOutcome(plainValue, expected, true);
      const to = fieldOutcome(numberedValue, expected, true);
      const report = fields[field];
      report.labelled++;
      report[to]++;
      report.transitions.push({
        fixture: pair.id,
        from,
        to,
        changed: !sameValue(plainValue, numberedValue),
        ...(plainValue === undefined ? {} : { plainValue }),
        ...(numberedValue === undefined ? {} : { numberedValue }),
      });
    }

    const statedPlain = FIELDS.filter(
      (field) => pair.plain[field]?.origin === "stated",
    );
    const statedNumbered = FIELDS.filter(
      (field) => pair.numbered[field]?.origin === "stated",
    );
    const stated = new Set([...statedPlain, ...statedNumbered]);
    if (stated.size > 0) {
      if (
        statedPlain.every((field) =>
          sameField(plainWithStatedFields[field], plainBefore[field]),
        ) &&
        statedNumbered.every((field) =>
          sameField(numberedWithStatedFields[field], numberedBefore[field]),
        )
      )
        statedFieldsPreserved.push(pair.id);
      else statedFieldsChanged.push(pair.id);
    }
    const provenanceKeys = [
      "kind",
      "sources",
      "provider",
      "sourceTags",
      "sourceCategories",
    ] as const;
    if (
      provenanceKeys.every(
        (key) =>
          JSON.stringify(plain[key]) === JSON.stringify(plainBefore[key]) &&
          JSON.stringify(numbered[key]) === JSON.stringify(numberedBefore[key]),
      )
    )
      provenancePreserved.push(pair.id);
    else provenanceChanged.push(pair.id);
  }

  const evaluatedNumbered = measureInference(
    pairs.map((pair) => ({
      entry: pair.numbered,
      category: pair.category,
      tasks: pair.tasks,
      useCases: pair.useCases,
    })),
  );
  for (const field of FIELDS) {
    const report = fields[field];
    const evaluated = evaluatedNumbered[field];
    if (
      report.correct !== evaluated.correct ||
      report.incorrect !== evaluated.wrong ||
      report.abstained !== evaluated.leftEmpty
    )
      throw new Error(
        `paired outcomes disagree with inference evaluator for ${field}`,
      );
  }

  return {
    validationBasis: "explicitly-synthetic-fixtures-only",
    realAccuracyClaimed: false,
    pairCount: pairs.length,
    fields,
    controls: {
      statedFieldsPreserved,
      statedFieldsChanged,
      provenancePreserved,
      provenanceChanged,
    },
  };
}

import type { Category, IndexEntry, Task } from "./index-entry.ts";
import { inferFields } from "./infer-fields.ts";

export type InferenceAbbreviationPair = {
  id: string;
  abbreviation: string;
  expansion: string;
  abbreviated: IndexEntry;
  expanded: IndexEntry;
  reference: {
    category?: Category;
    tasks?: readonly Task[];
    useCases?: readonly string[];
  };
};

export type AbbreviationOutcomeBucket = { count: number; ids: string[] };

export type AbbreviationFieldReport = {
  newlyCorrect: AbbreviationOutcomeBucket;
  lostCorrect: AbbreviationOutcomeBucket;
  unchangedCorrect: AbbreviationOutcomeBucket;
  unchangedMisses: AbbreviationOutcomeBucket;
  abstentions: AbbreviationOutcomeBucket;
  missingReference: AbbreviationOutcomeBucket;
  preservedStated: AbbreviationOutcomeBucket;
};

export type InferenceAbbreviationAuditReport = {
  pairedEntries: number;
  category: AbbreviationFieldReport;
  tasks: AbbreviationFieldReport;
  useCases: AbbreviationFieldReport;
  validationBasis: "supplied-pairs-and-labels-only";
};

const fields = ["category", "tasks", "useCases"] as const;
type Field = (typeof fields)[number];

function emptyBucket(): AbbreviationOutcomeBucket {
  return { count: 0, ids: [] };
}

function emptyField(): AbbreviationFieldReport {
  return {
    newlyCorrect: emptyBucket(),
    lostCorrect: emptyBucket(),
    unchangedCorrect: emptyBucket(),
    unchangedMisses: emptyBucket(),
    abstentions: emptyBucket(),
    missingReference: emptyBucket(),
    preservedStated: emptyBucket(),
  };
}

function record(bucket: AbbreviationOutcomeBucket, id: string): void {
  bucket.count++;
  bucket.ids.push(id);
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

function sameValue(actual: unknown, expected: unknown): boolean {
  if (Array.isArray(actual) && Array.isArray(expected)) {
    const left = actual.map(canonical).sort();
    const right = expected.map(canonical).sort();
    return (
      left.length === right.length &&
      left.every((value, i) => value === right[i])
    );
  }
  return actual === expected;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function replaceAbbreviation(
  text: string,
  abbreviation: string,
  expansion: string,
): string {
  const pattern = new RegExp(`\\b${escapeRegExp(abbreviation)}\\b`, "giu");
  return text.replace(pattern, expansion);
}

function assertPairWording(pair: InferenceAbbreviationPair): void {
  if (!pair.abbreviation.trim() || !pair.expansion.trim()) {
    throw new TypeError("abbreviation and expansion must be non-empty");
  }
  if (
    pair.abbreviated.id !== pair.expanded.id ||
    pair.abbreviated.id !== pair.id ||
    pair.abbreviated.sourceTags?.join("\u0000") !==
      pair.expanded.sourceTags?.join("\u0000") ||
    pair.abbreviated.sourceCategories?.join("\u0000") !==
      pair.expanded.sourceCategories?.join("\u0000")
  ) {
    throw new TypeError("paired entries must share identity and source labels");
  }

  let replaced = false;
  for (const key of ["name", "description"] as const) {
    const abbreviatedText = pair.abbreviated[key];
    const expandedText = pair.expanded[key];
    if (abbreviatedText === undefined || expandedText === undefined) {
      if (abbreviatedText !== expandedText) {
        throw new TypeError(
          "paired entries must differ only by the supplied abbreviation and expansion",
        );
      }
      continue;
    }
    const pattern = new RegExp(
      `\\b${escapeRegExp(pair.abbreviation)}\\b`,
      "giu",
    );
    if (pattern.test(abbreviatedText)) replaced = true;
    const transformed = replaceAbbreviation(
      abbreviatedText,
      pair.abbreviation,
      pair.expansion,
    );
    if (
      transformed.toLocaleLowerCase("en-US") !==
      expandedText.toLocaleLowerCase("en-US")
    ) {
      throw new TypeError(
        "paired entries must differ only by the supplied abbreviation and expansion",
      );
    }
  }
  if (!replaced)
    throw new TypeError("abbreviation must occur in paired wording");
}

function correct(prediction: unknown, reference: unknown): boolean {
  return prediction !== undefined && sameValue(prediction, reference);
}

/** Compare rule inference for explicitly paired wording and supplied labels. */
export function auditInferenceAbbreviations(
  pairs: readonly InferenceAbbreviationPair[],
): InferenceAbbreviationAuditReport {
  const report: InferenceAbbreviationAuditReport = {
    pairedEntries: pairs.length,
    category: emptyField(),
    tasks: emptyField(),
    useCases: emptyField(),
    validationBasis: "supplied-pairs-and-labels-only",
  };

  for (const pair of pairs) {
    assertPairWording(pair);
    const abbreviated = inferFields(structuredClone(pair.abbreviated));
    const expanded = inferFields(structuredClone(pair.expanded));
    for (const field of fields) {
      const fieldReport = report[field];
      const reference = pair.reference[field];
      if (reference === undefined) {
        record(fieldReport.missingReference, pair.id);
        continue;
      }
      if (
        pair.abbreviated[field]?.origin === "stated" ||
        pair.expanded[field]?.origin === "stated"
      ) {
        record(fieldReport.preservedStated, pair.id);
        continue;
      }
      const before = abbreviated[field]?.value;
      const after = expanded[field]?.value;
      if (before === undefined || after === undefined) {
        record(fieldReport.abstentions, pair.id);
        continue;
      }
      const beforeCorrect = correct(before, reference);
      const afterCorrect = correct(after, reference);
      if (!beforeCorrect && afterCorrect)
        record(fieldReport.newlyCorrect, pair.id);
      else if (beforeCorrect && !afterCorrect)
        record(fieldReport.lostCorrect, pair.id);
      else if (beforeCorrect) record(fieldReport.unchangedCorrect, pair.id);
      else record(fieldReport.unchangedMisses, pair.id);
    }
  }

  return report;
}

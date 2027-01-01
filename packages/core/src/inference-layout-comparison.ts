import type { IndexEntry, Task } from "./index-entry.ts";
import { inferFields, sameValue } from "./infer-fields.ts";

export const DESCRIPTION_LAYOUTS = ["plain", "wrapped", "bullet"] as const;
export type DescriptionLayout = (typeof DESCRIPTION_LAYOUTS)[number];
export type VariantDescriptionLayout = Exclude<DescriptionLayout, "plain">;

export const LAYOUT_COMPARISON_FIELDS = ["tasks", "useCases"] as const;
export type LayoutComparisonField = (typeof LAYOUT_COMPARISON_FIELDS)[number];

export type ExpectationStatus =
  "missing-label" | "explicit-empty" | "non-empty";

export type FieldLayoutOutcome =
  | "unlabelled"
  | "correct"
  | "correct-empty"
  | "missing"
  | "wrong"
  | "false-positive";

export type DiscrepancyKind =
  "lost" | "introduced-incorrectly" | "recovered" | "unlabelled-change";

export type LayoutComparisonExpected = {
  tasks?: Task[];
  useCases?: string[];
};

export type LayoutComparisonExample = {
  id: string;
  baseEntry: IndexEntry;
  descriptions: Record<DescriptionLayout, string>;
  expected?: LayoutComparisonExpected;
};

export type LayoutDiscrepancy = {
  id: string;
  field: LayoutComparisonField;
  layout: VariantDescriptionLayout;
  kind: DiscrepancyKind;
  expectationStatus: ExpectationStatus;
  plainOutcome: FieldLayoutOutcome;
  layoutOutcome: FieldLayoutOutcome;
  changedFromPlain: boolean;
};

export type LayoutVariantTotals = {
  comparisons: number;
  changedFromPlain: number;
  expectationCounts: Record<ExpectationStatus, number>;
  outcomeCounts: Record<FieldLayoutOutcome, number>;
  lost: number;
  introducedIncorrectly: number;
  recovered: number;
  unlabelledChanged: number;
};

export type StatedOverrideSummary = {
  category: { stated: number; preserved: number; changed: number };
  tasks: { stated: number; preserved: number; changed: number };
  useCases: { stated: number; preserved: number; changed: number };
};

export type LayoutFieldComparisonReport = {
  byLayout: Record<VariantDescriptionLayout, LayoutVariantTotals>;
  expectationCounts: Record<ExpectationStatus, number>;
  plainOutcomes: Record<FieldLayoutOutcome, number>;
  anyLayoutChangedCount: number;
  changeRate: number;
};

export type InferenceLayoutComparisonReport = {
  validationBasis: "explicitly-synthetic-supplied-examples-only";
  realAccuracyClaimed: false;
  pendingIssue: 183;
  exampleCount: number;
  fields: Record<LayoutComparisonField, LayoutFieldComparisonReport>;
  discrepancies: LayoutDiscrepancy[];
  statedOverrides: StatedOverrideSummary;
};

const VARIANT_LAYOUTS: readonly VariantDescriptionLayout[] = [
  "wrapped",
  "bullet",
];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function emptyExpectationCounts(): Record<ExpectationStatus, number> {
  return {
    "missing-label": 0,
    "explicit-empty": 0,
    "non-empty": 0,
  };
}

function emptyOutcomeCounts(): Record<FieldLayoutOutcome, number> {
  return {
    unlabelled: 0,
    correct: 0,
    "correct-empty": 0,
    missing: 0,
    wrong: 0,
    "false-positive": 0,
  };
}

function emptyVariantTotals(): LayoutVariantTotals {
  return {
    comparisons: 0,
    changedFromPlain: 0,
    expectationCounts: emptyExpectationCounts(),
    outcomeCounts: emptyOutcomeCounts(),
    lost: 0,
    introducedIncorrectly: 0,
    recovered: 0,
    unlabelledChanged: 0,
  };
}

function emptyFieldReport(): LayoutFieldComparisonReport {
  return {
    byLayout: {
      wrapped: emptyVariantTotals(),
      bullet: emptyVariantTotals(),
    },
    expectationCounts: emptyExpectationCounts(),
    plainOutcomes: emptyOutcomeCounts(),
    anyLayoutChangedCount: 0,
    changeRate: 0,
  };
}

function layoutContent(text: string, layout: DescriptionLayout): string {
  if (layout === "bullet") {
    text = text.replace(/^[ \t]*[-*+•][ \t]+/gmu, "");
  }
  return text.trim().replace(/\s+/gu, " ");
}

function validateExample(
  example: LayoutComparisonExample,
  seen: Set<string>,
): void {
  if (typeof example.id !== "string" || example.id.trim() === "") {
    throw new TypeError("example.id must be a non-empty string");
  }
  if (seen.has(example.id)) {
    throw new TypeError(`duplicate example id: ${example.id}`);
  }
  seen.add(example.id);

  if (!isPlainObject(example.baseEntry)) {
    throw new TypeError(`baseEntry must be a plain object for ${example.id}`);
  }
  if (example.baseEntry.id !== example.id) {
    throw new TypeError(`baseEntry.id mismatch for ${example.id}`);
  }
  if (!isPlainObject(example.descriptions)) {
    throw new TypeError(
      `descriptions must be a plain object for ${example.id}`,
    );
  }
  for (const layout of DESCRIPTION_LAYOUTS) {
    const text = example.descriptions[layout];
    if (typeof text !== "string" || text.trim() === "") {
      throw new TypeError(
        `descriptions.${layout} must be a non-empty string for ${example.id}`,
      );
    }
  }
  const plain = layoutContent(example.descriptions.plain, "plain");
  for (const layout of VARIANT_LAYOUTS) {
    if (layoutContent(example.descriptions[layout], layout) !== plain) {
      throw new TypeError(
        `descriptions.${layout} must match the text of descriptions.plain for ${example.id}`,
      );
    }
  }
  if (example.expected !== undefined) {
    if (!isPlainObject(example.expected)) {
      throw new TypeError(`expected must be a plain object for ${example.id}`);
    }
    for (const field of LAYOUT_COMPARISON_FIELDS) {
      const value = example.expected[field];
      if (value !== undefined && !Array.isArray(value)) {
        throw new TypeError(
          `expected.${field} must be an array or undefined for ${example.id}`,
        );
      }
    }
  }
}

function getExpectationStatus(
  expected: readonly unknown[] | undefined,
): ExpectationStatus {
  if (expected === undefined) return "missing-label";
  return expected.length === 0 ? "explicit-empty" : "non-empty";
}

function isEmptyFieldValue(value: unknown): boolean {
  return value === undefined || (Array.isArray(value) && value.length === 0);
}

function evaluateOutcome(
  actual: unknown,
  expected: readonly unknown[] | undefined,
): FieldLayoutOutcome {
  if (expected === undefined) return "unlabelled";
  if (expected.length === 0) {
    return isEmptyFieldValue(actual) ? "correct-empty" : "false-positive";
  }
  if (isEmptyFieldValue(actual)) return "missing";
  return sameValue(actual, expected) ? "correct" : "wrong";
}

function isCorrectOutcome(outcome: FieldLayoutOutcome): boolean {
  return outcome === "correct" || outcome === "correct-empty";
}

function isIncorrectOutcome(outcome: FieldLayoutOutcome): boolean {
  return outcome === "wrong" || outcome === "false-positive";
}

function sameMarkedField(
  actual: IndexEntry["category" | "tasks" | "useCases"],
  expected: IndexEntry["category" | "tasks" | "useCases"],
): boolean {
  return (
    actual?.origin === expected?.origin &&
    sameValue(actual?.value, expected?.value)
  );
}

/**
 * Compares task and use-case inference across plain, wrapped-paragraph, and
 * bullet-list descriptions. Only whitespace and line-leading bullet markers
 * may vary. Inference receives the original text for each layout.
 * Reports contain discrepancy metadata without raw descriptions.
 */
export function compareInferenceLayouts(
  examples: readonly LayoutComparisonExample[],
  infer: (entry: IndexEntry) => IndexEntry = inferFields,
): InferenceLayoutComparisonReport {
  const fields: Record<LayoutComparisonField, LayoutFieldComparisonReport> = {
    tasks: emptyFieldReport(),
    useCases: emptyFieldReport(),
  };
  const statedOverrides: StatedOverrideSummary = {
    category: { stated: 0, preserved: 0, changed: 0 },
    tasks: { stated: 0, preserved: 0, changed: 0 },
    useCases: { stated: 0, preserved: 0, changed: 0 },
  };
  const discrepancies: LayoutDiscrepancy[] = [];
  const seen = new Set<string>();

  for (const example of examples) {
    validateExample(example, seen);

    const results = {} as Record<DescriptionLayout, IndexEntry>;
    for (const layout of DESCRIPTION_LAYOUTS) {
      const input = structuredClone(example.baseEntry);
      input.description = example.descriptions[layout];
      results[layout] = infer(input);
    }

    for (const overrideField of ["category", "tasks", "useCases"] as const) {
      const original = example.baseEntry[overrideField];
      if (original?.origin !== "stated") continue;
      statedOverrides[overrideField].stated++;
      const allPreserved = DESCRIPTION_LAYOUTS.every((layout) =>
        sameMarkedField(results[layout][overrideField], original),
      );
      if (allPreserved) statedOverrides[overrideField].preserved++;
      else statedOverrides[overrideField].changed++;
    }

    for (const field of LAYOUT_COMPARISON_FIELDS) {
      const expected = example.expected?.[field];
      const expectationStatus = getExpectationStatus(expected);
      const plainValue = results.plain[field]?.value;
      const plainOutcome = evaluateOutcome(plainValue, expected);
      const fieldReport = fields[field];

      fieldReport.expectationCounts[expectationStatus]++;
      fieldReport.plainOutcomes[plainOutcome]++;

      let anyVariantChanged = false;
      for (const layout of VARIANT_LAYOUTS) {
        const layoutValue = results[layout][field]?.value;
        const layoutOutcome = evaluateOutcome(layoutValue, expected);
        const changedFromPlain = !sameValue(plainValue, layoutValue);
        const totals = fieldReport.byLayout[layout];

        totals.comparisons++;
        totals.expectationCounts[expectationStatus]++;
        totals.outcomeCounts[layoutOutcome]++;
        if (changedFromPlain) {
          totals.changedFromPlain++;
          anyVariantChanged = true;
        }

        const recordDiscrepancy = (kind: DiscrepancyKind): void => {
          discrepancies.push({
            id: example.id,
            field,
            layout,
            kind,
            expectationStatus,
            plainOutcome,
            layoutOutcome,
            changedFromPlain,
          });
        };

        if (expectationStatus === "missing-label") {
          if (changedFromPlain) {
            totals.unlabelledChanged++;
            recordDiscrepancy("unlabelled-change");
          }
          continue;
        }

        if (
          !isCorrectOutcome(plainOutcome) &&
          isCorrectOutcome(layoutOutcome)
        ) {
          totals.recovered++;
          recordDiscrepancy("recovered");
        }
        if (plainOutcome === "correct" && layoutOutcome !== "correct") {
          totals.lost++;
          recordDiscrepancy("lost");
        }
        if (isIncorrectOutcome(layoutOutcome) && changedFromPlain) {
          totals.introducedIncorrectly++;
          recordDiscrepancy("introduced-incorrectly");
        }
      }

      if (anyVariantChanged) fieldReport.anyLayoutChangedCount++;
    }
  }

  for (const field of LAYOUT_COMPARISON_FIELDS) {
    const fieldReport = fields[field];
    fieldReport.changeRate =
      examples.length === 0
        ? 0
        : fieldReport.anyLayoutChangedCount / examples.length;
  }

  return {
    validationBasis: "explicitly-synthetic-supplied-examples-only",
    realAccuracyClaimed: false,
    pendingIssue: 183,
    exampleCount: examples.length,
    fields,
    discrepancies,
    statedOverrides,
  };
}

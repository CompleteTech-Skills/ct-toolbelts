import type { Category, IndexEntry } from "./index-entry.ts";
import { inferFields, measureInference } from "./infer-fields.ts";
import {
  handoffCategoryReviewLabels,
  type CategoryReviewLabelHandoff,
} from "./category-review-label-handoff.ts";
import type { CategoryReviewAdjudication } from "./category-review-adjudication.ts";

export type ReviewedCategoryError = {
  id: string;
  expectedCategory: Category;
  actualCategory: Category | null;
  outcome: "wrong" | "abstained";
};

type ReviewedCategoryGroup = {
  evaluation: ReturnType<typeof measureInference>["category"];
  errors: ReviewedCategoryError[];
};

export type InferenceReviewedCategoryErrors = {
  evaluation: ReturnType<typeof measureInference>;
  agreed: ReviewedCategoryGroup;
  resolved: ReviewedCategoryGroup;
  counts: {
    agreed: number;
    resolved: number;
    unresolved: number;
    missing: number;
    excluded: number;
    totalReviewed: number;
  };
};

type Accepted = Extract<
  CategoryReviewLabelHandoff["accepted"][number],
  { status: "agreed" | "resolved" }
>;

function withoutTargetFields(entry: IndexEntry): IndexEntry {
  const input = { ...entry };
  delete input.category;
  delete input.tasks;
  delete input.useCases;
  return input;
}

function groupReport(items: readonly Accepted[]): ReviewedCategoryGroup {
  const evaluation = measureInference(
    items.map((item) => ({
      entry: item.entry,
      category: item.expectedCategory,
    })),
  ).category;
  const errors: ReviewedCategoryError[] = [];
  for (const item of items) {
    const actualCategory = inferFields(withoutTargetFields(item.entry)).category
      ?.value;
    if (actualCategory === item.expectedCategory) continue;
    errors.push({
      id: item.id,
      expectedCategory: item.expectedCategory,
      actualCategory: actualCategory ?? null,
      outcome: actualCategory === undefined ? "abstained" : "wrong",
    });
  }
  return { evaluation, errors };
}

/**
 * Measures reviewed category labels using the same label-withholding inference
 * evaluation as measureInference, while keeping reviewer agreement separate
 * from disagreements that were explicitly adjudicated.
 */
export function measureReviewedCategoryErrors(
  adjudication: CategoryReviewAdjudication,
  snapshot: readonly unknown[],
): InferenceReviewedCategoryErrors {
  const handoff = handoffCategoryReviewLabels(adjudication, snapshot);
  const agreedItems = handoff.accepted.filter(
    (item) => item.status === "agreed",
  );
  const resolvedItems = handoff.accepted.filter(
    (item) => item.status === "resolved",
  );
  const accepted = [...agreedItems, ...resolvedItems];
  const evaluation = measureInference(
    accepted.map((item) => ({
      entry: item.entry,
      category: item.expectedCategory,
    })),
  );
  return {
    evaluation,
    agreed: groupReport(agreedItems),
    resolved: groupReport(resolvedItems),
    counts: {
      agreed: handoff.counts.acceptedByStatus.agreed,
      resolved: handoff.counts.acceptedByStatus.resolved,
      unresolved: handoff.counts.excludedByReason["unresolved-review"],
      missing: handoff.counts.excludedByReason["missing-review"],
      excluded: handoff.counts.excluded,
      totalReviewed: handoff.counts.total,
    },
  };
}

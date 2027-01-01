import type { Category, IndexEntry } from "./index-entry.ts";
import { inferFields } from "./infer-fields.ts";

export type InferenceTagConflictCase = {
  entry: IndexEntry;
  label?: Category;
};

export type InferenceTagConflictPartition =
  "same-category" | "different-categories" | "no-answer";

export type InferenceTagConflictCounts = {
  correct: number;
  mistakes: number;
  abstentions: number;
  unlabelled: number;
  mistakeListingIds: string[];
};

export type InferenceTagConflictReview = {
  partitions: Record<InferenceTagConflictPartition, InferenceTagConflictCounts>;
  validationBasis: "caller-supplied-labels-only";
};

function counts(): InferenceTagConflictCounts {
  return {
    correct: 0,
    mistakes: 0,
    abstentions: 0,
    unlabelled: 0,
    mistakeListingIds: [],
  };
}

function predict(entry: IndexEntry): Category | undefined {
  return inferFields(entry).category?.value;
}

function textPrediction(entry: IndexEntry): Category | undefined {
  const textOnly: IndexEntry = { ...entry };
  delete textOnly.category;
  delete textOnly.sourceTags;
  delete textOnly.sourceCategories;
  return predict(textOnly);
}

function tagsPrediction(entry: IndexEntry): Category | undefined {
  const tagsOnly: IndexEntry = {
    ...entry,
    name: "listing",
  };
  delete tagsOnly.category;
  delete tagsOnly.description;
  return predict(tagsOnly);
}

function partition(
  text: Category | undefined,
  tags: Category | undefined,
): InferenceTagConflictPartition {
  if (
    text === undefined ||
    tags === undefined ||
    text === "other" ||
    tags === "other"
  )
    return "no-answer";
  return text === tags ? "same-category" : "different-categories";
}

/**
 * Measures combined category inference by whether text and tags agree alone.
 * A prediction of `other` is an abstention because it means no category clearly
 * fits; this remains true when the supplied label is also `other`.
 */
export function reviewInferenceTagConflicts(
  cases: readonly InferenceTagConflictCase[],
): InferenceTagConflictReview {
  const partitions: Record<
    InferenceTagConflictPartition,
    InferenceTagConflictCounts
  > = {
    "same-category": counts(),
    "different-categories": counts(),
    "no-answer": counts(),
  };

  for (const item of cases) {
    const group =
      partitions[
        partition(textPrediction(item.entry), tagsPrediction(item.entry))
      ];
    if (item.label === undefined) {
      group.unlabelled++;
      continue;
    }

    const prediction = predict(item.entry);
    if (prediction === undefined || prediction === "other") group.abstentions++;
    else if (prediction === item.label) group.correct++;
    else {
      group.mistakes++;
      group.mistakeListingIds.push(item.entry.id);
    }
  }

  return {
    partitions,
    validationBasis: "caller-supplied-labels-only",
  };
}

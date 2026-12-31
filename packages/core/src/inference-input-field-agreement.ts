import { inferFields } from "./infer-fields.ts";
import type { Category, IndexEntry, Marked } from "./index-entry.ts";

export type InferenceInputFieldCase = {
  entry: IndexEntry;
  label?: Category;
};

type IsolatedCategories = {
  name: Category | null;
  description?: Category | null;
  tags?: Category | null;
};

export type InferenceInputFieldReview = {
  id: string;
  label: Category;
  isolated: IsolatedCategories;
  combined: Marked<Category> | null;
};

export type InferenceInputFieldAgreement = {
  validationBasis: "caller-supplied-labels-only";
  labelled: number;
  unlabelledIds: string[];
  conflictFrequency: {
    conflicts: number;
    comparable: number;
    rate: number | null;
  };
  agreement: InferenceInputFieldReview[];
  singleInformative: InferenceInputFieldReview[];
  allAbstained: InferenceInputFieldReview[];
  conflicts: {
    agrees: InferenceInputFieldReview[];
    abstains: InferenceInputFieldReview[];
    different: InferenceInputFieldReview[];
  };
};

function isolate(entry: IndexEntry): IsolatedCategories {
  // Keep source categories with tags, as the category rules score them together.
  const base: IndexEntry = {
    ...entry,
    name: "helper",
    description: undefined,
    sourceTags: undefined,
    sourceCategories: undefined,
    category: undefined,
  };
  const isolated: IsolatedCategories = {
    name: inferFields({ ...base, name: entry.name }).category?.value ?? null,
  };
  if (entry.description?.trim()) {
    isolated.description =
      inferFields({ ...base, description: entry.description }).category
        ?.value ?? null;
  }
  if (entry.sourceTags?.length || entry.sourceCategories?.length) {
    isolated.tags =
      inferFields({
        ...base,
        sourceTags: entry.sourceTags,
        sourceCategories: entry.sourceCategories,
      }).category?.value ?? null;
  }
  return isolated;
}

function assertUniqueListingIds(
  cases: readonly InferenceInputFieldCase[],
): void {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const { entry } of cases) {
    if (seen.has(entry.id)) duplicates.add(entry.id);
    else seen.add(entry.id);
  }
  if (duplicates.size > 0) {
    const ids = [...duplicates].sort().join(", ");
    throw new TypeError(`duplicate listing IDs: ${ids}`);
  }
}

/**
 * Reject repeated IDs across all cases, including unlabelled listings.
 * Count each labelled listing once. At least two isolated answers are needed
 * to compare fields. As in the tag conflict review, "other" is an abstention.
 * Only the combined run sees a category stated by the source.
 */
export function measureInferenceInputFieldAgreement(
  cases: readonly InferenceInputFieldCase[],
): InferenceInputFieldAgreement {
  assertUniqueListingIds(cases);

  const unlabelledIds: string[] = [];
  const agreement: InferenceInputFieldReview[] = [];
  const singleInformative: InferenceInputFieldReview[] = [];
  const allAbstained: InferenceInputFieldReview[] = [];
  const conflicts: InferenceInputFieldAgreement["conflicts"] = {
    agrees: [],
    abstains: [],
    different: [],
  };

  for (const { entry, label } of cases) {
    if (label === undefined) {
      unlabelledIds.push(entry.id);
      continue;
    }

    const isolated = isolate(entry);
    const answers = Object.values(isolated).filter(
      (value) => value !== null && value !== "other",
    );
    const combined = inferFields(entry).category;
    const row = {
      id: entry.id,
      label,
      isolated,
      combined: combined ? { ...combined } : null,
    };
    if (answers.length === 0) allAbstained.push(row);
    else if (answers.length === 1) singleInformative.push(row);
    else if (new Set(answers).size === 1) agreement.push(row);
    else if (!combined || combined.value === "other")
      conflicts.abstains.push(row);
    else if (combined.value === label) conflicts.agrees.push(row);
    else conflicts.different.push(row);
  }

  const count =
    conflicts.agrees.length +
    conflicts.abstains.length +
    conflicts.different.length;
  const comparable = count + agreement.length;
  return {
    validationBasis: "caller-supplied-labels-only",
    labelled: cases.length - unlabelledIds.length,
    unlabelledIds,
    conflictFrequency: {
      conflicts: count,
      comparable,
      rate: comparable ? count / comparable : null,
    },
    agreement,
    singleInformative,
    allAbstained,
    conflicts,
  };
}

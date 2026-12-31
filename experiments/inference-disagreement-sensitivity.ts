import { inferFields } from "../packages/core/src/infer-fields.ts";
import {
  CATEGORIES,
  checkIndexEntry,
  type Category,
  type IndexEntry,
} from "../packages/core/src/index-entry.ts";

export type ReviewDataKind = "synthetic" | "hand-labelled";

export type CategoryReviewItemInput = {
  readonly id: string;
  readonly category: "" | Category;
  readonly reason?: string;
  readonly name?: string;
  readonly description?: string;
};

export type CategoryReviewInput = {
  readonly reviewer: string;
  readonly items: readonly CategoryReviewItemInput[];
};

export type InferenceDisagreementSensitivityOptions = {
  readonly dataKind?: ReviewDataKind;
  readonly infer?: (entry: IndexEntry) => IndexEntry;
};

export type ReviewProvenance = {
  readonly dataKind: ReviewDataKind;
  readonly isSynthetic: boolean;
  readonly claimsNewHumanEvaluation: false;
  readonly note: string;
};

export type SampleSummary = {
  readonly totalListings: number;
  readonly eligibleListings: number;
  readonly pairedCount: number;
  readonly evaluatedCount: number;
  readonly reviewersAgreedCount: number;
  readonly reviewersDisagreedCount: number;
  readonly reviewerAgreementRate: number | null;
};

export type ReviewerAccuracy = {
  readonly reviewer: string;
  readonly correct: number;
  readonly wrong: number;
  readonly abstained: number;
  readonly total: number;
  readonly accuracyIncludingAbstentions: number | null;
  readonly accuracyWhenAnswered: number | null;
};

export type MatchBreakdown = {
  readonly matchedBoth: number;
  readonly matchedOne: number;
  readonly matchedReviewer1Only: number;
  readonly matchedReviewer2Only: number;
  readonly matchedNeither: number;
  readonly abstained: number;
};

export type DisagreementMatchBreakdown = {
  readonly total: number;
  readonly matchedReviewer1Only: number;
  readonly matchedReviewer2Only: number;
  readonly matchedNeither: number;
  readonly abstained: number;
};

export type SensitivityGap = {
  readonly accuracyDelta: number | null;
  readonly absoluteAccuracyGap: number | null;
  readonly accuracyWhenAnsweredGap: number | null;
};

export type AbstentionCounts = {
  readonly reviewer1BlankCount: number;
  readonly reviewer2BlankCount: number;
  readonly reviewer1MissingCount: number;
  readonly reviewer2MissingCount: number;
  readonly inferenceAbstainedOnPairedCount: number;
  readonly inferenceAbstainedOnUnpairedCount: number;
};

export type ReviewerCell = "" | Category | null;

export type PairedRowOutcome =
  | "matched-both"
  | "matched-reviewer-1-only"
  | "matched-reviewer-2-only"
  | "matched-neither"
  | "abstained";

export type PairedListingRow = {
  readonly id: string;
  readonly name: string;
  readonly inferredCategory: Category | null;
  readonly reviewer1Category: Category;
  readonly reviewer2Category: Category;
  readonly reviewersAgreed: boolean;
  readonly outcome: PairedRowOutcome;
};

export type UnpairedListingRow = {
  readonly id: string;
  readonly name: string;
  readonly inferredCategory: Category | null;
  readonly reviewer1Category: ReviewerCell;
  readonly reviewer2Category: ReviewerCell;
  readonly reason: "reviewer-1-only" | "reviewer-2-only" | "neither";
};

export type UnpairedSummary = {
  readonly total: number;
  readonly reviewer1OnlyCount: number;
  readonly reviewer2OnlyCount: number;
  readonly neitherCount: number;
  readonly rows: readonly UnpairedListingRow[];
};

export type SourceStatedRow = {
  readonly id: string;
  readonly name: string;
  readonly statedCategory: Category;
  readonly reviewer1Category: ReviewerCell;
  readonly reviewer2Category: ReviewerCell;
  readonly untouched: true;
};

export type SourceStatedSummary = {
  readonly total: number;
  readonly rows: readonly SourceStatedRow[];
};

export type UnknownReviewIds = {
  readonly reviewer1: readonly string[];
  readonly reviewer2: readonly string[];
};

export type InferenceDisagreementSensitivityReport = {
  readonly provenance: ReviewProvenance;
  readonly sample: SampleSummary;
  readonly reviewer1: ReviewerAccuracy;
  readonly reviewer2: ReviewerAccuracy;
  readonly sensitivity: SensitivityGap;
  readonly matches: MatchBreakdown;
  readonly disagreementMatches: DisagreementMatchBreakdown;
  readonly abstentions: AbstentionCounts;
  readonly pairedRows: readonly PairedListingRow[];
  readonly unpaired: UnpairedSummary;
  readonly sourceStated: SourceStatedSummary;
  readonly unknownReviewIds: UnknownReviewIds;
};

const CATEGORY_SET: ReadonlySet<string> = new Set(CATEGORIES);
const REVIEW_ITEM_KEYS = [
  "id",
  "category",
  "reason",
  "name",
  "description",
] as const;

const compareCodeUnits = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function requirePlainObject(
  value: unknown,
  field: string,
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${field} must be a plain object`);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(`${field} must be a plain object`);
  }
  if (Reflect.ownKeys(value).some((key) => typeof key !== "string")) {
    throw new TypeError(`${field} has an unknown key`);
  }
  return value as Record<string, unknown>;
}

function exactKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  field: string,
): void {
  for (const key of Object.getOwnPropertyNames(record)) {
    if (!allowed.includes(key)) {
      throw new TypeError(`${field} has unknown key ${key}`);
    }
  }
}

type ParsedReview = {
  readonly reviewer: string;
  readonly byId: Map<string, "" | Category>;
};

function parseReviewInput(value: unknown, field: string): ParsedReview {
  const record = requirePlainObject(value, field);
  exactKeys(record, ["reviewer", "items"], field);

  if (typeof record.reviewer !== "string" || record.reviewer.trim() === "") {
    throw new TypeError(`${field}.reviewer must be a non-empty string`);
  }

  if (!Array.isArray(record.items)) {
    throw new TypeError(`${field}.items must be an array`);
  }

  const byId = new Map<string, "" | Category>();
  const duplicates = new Set<string>();

  for (let index = 0; index < record.items.length; index += 1) {
    if (!Object.hasOwn(record.items, index)) {
      throw new TypeError(`${field}.items[${index}] is missing`);
    }
    const item = requirePlainObject(
      record.items[index],
      `${field}.items[${index}]`,
    );
    exactKeys(item, REVIEW_ITEM_KEYS, `${field}.items[${index}]`);

    if (typeof item.id !== "string" || item.id.trim() === "") {
      throw new TypeError(
        `${field}.items[${index}].id must be a non-empty string`,
      );
    }
    if (
      typeof item.category !== "string" ||
      (item.category !== "" && !CATEGORY_SET.has(item.category))
    ) {
      throw new TypeError(
        `${field}.items[${index}].category must be "" or a valid fixed category`,
      );
    }
    if (Object.hasOwn(item, "reason") && typeof item.reason !== "string") {
      throw new TypeError(`${field}.items[${index}].reason must be a string`);
    }
    if (Object.hasOwn(item, "name") && typeof item.name !== "string") {
      throw new TypeError(`${field}.items[${index}].name must be a string`);
    }
    if (
      Object.hasOwn(item, "description") &&
      typeof item.description !== "string"
    ) {
      throw new TypeError(
        `${field}.items[${index}].description must be a string`,
      );
    }

    if (byId.has(item.id)) {
      duplicates.add(item.id);
      continue;
    }
    byId.set(item.id, item.category as "" | Category);
  }

  if (duplicates.size > 0) {
    const ids = [...duplicates].sort(compareCodeUnits).join(", ");
    throw new TypeError(`${field}.items has duplicate IDs: ${ids}`);
  }

  return { reviewer: record.reviewer, byId };
}

function buildProvenance(dataKind: ReviewDataKind): ReviewProvenance {
  if (dataKind === "synthetic") {
    return {
      dataKind: "synthetic",
      isSynthetic: true,
      claimsNewHumanEvaluation: false,
      note: "Uses synthetic review labels for sensitivity testing only; does not claim a new human evaluation.",
    };
  }
  return {
    dataKind: "hand-labelled",
    isSynthetic: false,
    claimsNewHumanEvaluation: false,
    note: "Uses supplied hand-labelled review data; does not claim a new human evaluation.",
  };
}

function cloneEntryForInference(entry: IndexEntry): IndexEntry {
  const clone: IndexEntry = { ...entry };
  if (clone.category?.origin !== "stated") {
    delete clone.category;
  }
  return clone;
}

function rateOrNull(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : numerator / denominator;
}

/**
 * Measures how disagreement between two independent category reviews affects
 * the reported accuracy of inferred categories on the same paired sample.
 *
 * Joins listings and both reviews strictly by listing `id`. Applies the
 * existing inference function only to listings eligible for a worked-out
 * category, leaving source-stated categories untouched and outside the paired
 * inferred-category denominator. Never mutates inputs and does not claim a
 * new human evaluation.
 */
export function analyzeInferenceDisagreementSensitivity(
  listings: readonly unknown[],
  reviewer1Input: CategoryReviewInput,
  reviewer2Input: CategoryReviewInput,
  options: InferenceDisagreementSensitivityOptions = {},
): InferenceDisagreementSensitivityReport {
  if (!Array.isArray(listings)) {
    throw new TypeError("listings must be an array");
  }

  const parsedOptions = requirePlainObject(options, "options");
  exactKeys(parsedOptions, ["dataKind", "infer"], "options");

  const dataKind = parsedOptions.dataKind ?? "synthetic";
  if (dataKind !== "synthetic" && dataKind !== "hand-labelled") {
    throw new TypeError(
      'options.dataKind must be "synthetic" or "hand-labelled"',
    );
  }

  const infer =
    parsedOptions.infer === undefined ? inferFields : parsedOptions.infer;
  if (typeof infer !== "function") {
    throw new TypeError("options.infer must be a function");
  }

  const review1 = parseReviewInput(reviewer1Input, "reviewer1");
  const review2 = parseReviewInput(reviewer2Input, "reviewer2");

  const entryById = new Map<string, IndexEntry>();
  const duplicateListingIds = new Set<string>();

  for (let index = 0; index < listings.length; index += 1) {
    if (!Object.hasOwn(listings, index)) {
      throw new TypeError(`listings[${index}] is missing`);
    }
    const entry = checkIndexEntry(listings[index]);
    if (entryById.has(entry.id)) {
      duplicateListingIds.add(entry.id);
      continue;
    }
    entryById.set(entry.id, entry);
  }

  if (duplicateListingIds.size > 0) {
    const ids = [...duplicateListingIds].sort(compareCodeUnits).join(", ");
    throw new TypeError(`duplicate listing IDs: ${ids}`);
  }

  const unknownReviewIds: UnknownReviewIds = {
    reviewer1: [...review1.byId.keys()]
      .filter((id) => !entryById.has(id))
      .sort(compareCodeUnits),
    reviewer2: [...review2.byId.keys()]
      .filter((id) => !entryById.has(id))
      .sort(compareCodeUnits),
  };

  let eligibleListings = 0;
  let reviewersAgreedCount = 0;
  let reviewersDisagreedCount = 0;

  let r1Correct = 0;
  let r1Wrong = 0;
  let r2Correct = 0;
  let r2Wrong = 0;
  let pairedAbstained = 0;

  let matchedBoth = 0;
  let matchedReviewer1Only = 0;
  let matchedReviewer2Only = 0;
  let matchedNeither = 0;

  let disMatchedR1Only = 0;
  let disMatchedR2Only = 0;
  let disMatchedNeither = 0;
  let disAbstained = 0;

  let reviewer1BlankCount = 0;
  let reviewer2BlankCount = 0;
  let reviewer1MissingCount = 0;
  let reviewer2MissingCount = 0;
  let inferenceAbstainedOnUnpairedCount = 0;

  let unpairedR1Only = 0;
  let unpairedR2Only = 0;
  let unpairedNeither = 0;

  const pairedRows: PairedListingRow[] = [];
  const unpairedRows: UnpairedListingRow[] = [];
  const sourceStatedRows: SourceStatedRow[] = [];

  const sortedIds = [...entryById.keys()].sort(compareCodeUnits);

  for (const id of sortedIds) {
    const entry = entryById.get(id)!;
    const hasR1 = review1.byId.has(id);
    const hasR2 = review2.byId.has(id);
    const rawR1: ReviewerCell = hasR1 ? review1.byId.get(id)! : null;
    const rawR2: ReviewerCell = hasR2 ? review2.byId.get(id)! : null;

    if (entry.category?.origin === "stated") {
      sourceStatedRows.push({
        id: entry.id,
        name: entry.name,
        statedCategory: entry.category.value,
        reviewer1Category: rawR1,
        reviewer2Category: rawR2,
        untouched: true,
      });
      continue;
    }

    eligibleListings += 1;
    if (!hasR1) reviewer1MissingCount += 1;
    else if (rawR1 === "") reviewer1BlankCount += 1;
    if (!hasR2) reviewer2MissingCount += 1;
    else if (rawR2 === "") reviewer2BlankCount += 1;

    const inferredEntry = (infer as (entry: IndexEntry) => IndexEntry)(
      cloneEntryForInference(entry),
    );
    const inferredCategory: Category | null =
      inferredEntry.category?.value ?? null;

    const r1Answered = rawR1 !== null && rawR1 !== "";
    const r2Answered = rawR2 !== null && rawR2 !== "";

    if (!r1Answered || !r2Answered) {
      if (inferredCategory === null) {
        inferenceAbstainedOnUnpairedCount += 1;
      }
      let reason: UnpairedListingRow["reason"];
      if (r1Answered) {
        reason = "reviewer-1-only";
        unpairedR1Only += 1;
      } else if (r2Answered) {
        reason = "reviewer-2-only";
        unpairedR2Only += 1;
      } else {
        reason = "neither";
        unpairedNeither += 1;
      }
      unpairedRows.push({
        id: entry.id,
        name: entry.name,
        inferredCategory,
        reviewer1Category: rawR1,
        reviewer2Category: rawR2,
        reason,
      });
      continue;
    }

    const r1Category = rawR1 as Category;
    const r2Category = rawR2 as Category;
    const reviewersAgreed = r1Category === r2Category;
    if (reviewersAgreed) {
      reviewersAgreedCount += 1;
    } else {
      reviewersDisagreedCount += 1;
    }

    let outcome: PairedRowOutcome;
    if (inferredCategory === null) {
      outcome = "abstained";
      pairedAbstained += 1;
      if (!reviewersAgreed) disAbstained += 1;
    } else {
      const hitR1 = inferredCategory === r1Category;
      const hitR2 = inferredCategory === r2Category;

      if (hitR1) r1Correct += 1;
      else r1Wrong += 1;
      if (hitR2) r2Correct += 1;
      else r2Wrong += 1;

      if (hitR1 && hitR2) {
        outcome = "matched-both";
        matchedBoth += 1;
      } else if (hitR1) {
        outcome = "matched-reviewer-1-only";
        matchedReviewer1Only += 1;
        if (!reviewersAgreed) disMatchedR1Only += 1;
      } else if (hitR2) {
        outcome = "matched-reviewer-2-only";
        matchedReviewer2Only += 1;
        if (!reviewersAgreed) disMatchedR2Only += 1;
      } else {
        outcome = "matched-neither";
        matchedNeither += 1;
        if (!reviewersAgreed) disMatchedNeither += 1;
      }
    }

    pairedRows.push({
      id: entry.id,
      name: entry.name,
      inferredCategory,
      reviewer1Category: r1Category,
      reviewer2Category: r2Category,
      reviewersAgreed,
      outcome,
    });
  }

  const pairedCount = pairedRows.length;
  const evaluatedCount = pairedCount - pairedAbstained;

  const r1AccAll = rateOrNull(r1Correct, pairedCount);
  const r2AccAll = rateOrNull(r2Correct, pairedCount);
  const r1AccAnswered = rateOrNull(r1Correct, evaluatedCount);
  const r2AccAnswered = rateOrNull(r2Correct, evaluatedCount);

  const accuracyDelta =
    r1AccAll === null || r2AccAll === null ? null : r1AccAll - r2AccAll;
  const accuracyWhenAnsweredGap =
    r1AccAnswered === null || r2AccAnswered === null
      ? null
      : Math.abs(r1AccAnswered - r2AccAnswered);

  return {
    provenance: buildProvenance(dataKind),
    sample: {
      totalListings: entryById.size,
      eligibleListings,
      pairedCount,
      evaluatedCount,
      reviewersAgreedCount,
      reviewersDisagreedCount,
      reviewerAgreementRate: rateOrNull(reviewersAgreedCount, pairedCount),
    },
    reviewer1: {
      reviewer: review1.reviewer,
      correct: r1Correct,
      wrong: r1Wrong,
      abstained: pairedAbstained,
      total: pairedCount,
      accuracyIncludingAbstentions: r1AccAll,
      accuracyWhenAnswered: r1AccAnswered,
    },
    reviewer2: {
      reviewer: review2.reviewer,
      correct: r2Correct,
      wrong: r2Wrong,
      abstained: pairedAbstained,
      total: pairedCount,
      accuracyIncludingAbstentions: r2AccAll,
      accuracyWhenAnswered: r2AccAnswered,
    },
    sensitivity: {
      accuracyDelta,
      absoluteAccuracyGap:
        accuracyDelta === null ? null : Math.abs(accuracyDelta),
      accuracyWhenAnsweredGap,
    },
    matches: {
      matchedBoth,
      matchedOne: matchedReviewer1Only + matchedReviewer2Only,
      matchedReviewer1Only,
      matchedReviewer2Only,
      matchedNeither,
      abstained: pairedAbstained,
    },
    disagreementMatches: {
      total: reviewersDisagreedCount,
      matchedReviewer1Only: disMatchedR1Only,
      matchedReviewer2Only: disMatchedR2Only,
      matchedNeither: disMatchedNeither,
      abstained: disAbstained,
    },
    abstentions: {
      reviewer1BlankCount,
      reviewer2BlankCount,
      reviewer1MissingCount,
      reviewer2MissingCount,
      inferenceAbstainedOnPairedCount: pairedAbstained,
      inferenceAbstainedOnUnpairedCount,
    },
    pairedRows,
    unpaired: {
      total: unpairedRows.length,
      reviewer1OnlyCount: unpairedR1Only,
      reviewer2OnlyCount: unpairedR2Only,
      neitherCount: unpairedNeither,
      rows: unpairedRows,
    },
    sourceStated: {
      total: sourceStatedRows.length,
      rows: sourceStatedRows,
    },
    unknownReviewIds,
  };
}

function formatRate(value: number | null): string {
  return value === null ? "n/a" : `${(value * 100).toFixed(1)}%`;
}

export function formatDisagreementSensitivityMarkdown(
  report: InferenceDisagreementSensitivityReport,
): string {
  const lines = [
    "# Inference Disagreement Sensitivity",
    "",
    `- Data kind: ${report.provenance.dataKind}`,
    `- Note: ${report.provenance.note}`,
    `- Total listings: ${report.sample.totalListings}`,
    `- Eligible for worked-out category: ${report.sample.eligibleListings}`,
    `- Source-stated (untouched): ${report.sourceStated.total}`,
    `- Paired sample: ${report.sample.pairedCount}`,
    `- Reviewer agreement: ${report.sample.reviewersAgreedCount}/${report.sample.pairedCount} (${formatRate(report.sample.reviewerAgreementRate)})`,
    `- Accuracy vs ${report.reviewer1.reviewer}: ${report.reviewer1.correct}/${report.reviewer1.total} (${formatRate(report.reviewer1.accuracyIncludingAbstentions)})`,
    `- Accuracy vs ${report.reviewer2.reviewer}: ${report.reviewer2.correct}/${report.reviewer2.total} (${formatRate(report.reviewer2.accuracyIncludingAbstentions)})`,
    `- Absolute accuracy gap: ${formatRate(report.sensitivity.absoluteAccuracyGap)}`,
    `- Matched both: ${report.matches.matchedBoth}`,
    `- Matched one: ${report.matches.matchedOne} (${report.reviewer1.reviewer} only: ${report.matches.matchedReviewer1Only}, ${report.reviewer2.reviewer} only: ${report.matches.matchedReviewer2Only})`,
    `- Matched neither: ${report.matches.matchedNeither}`,
    `- Inference abstentions (paired): ${report.matches.abstained}`,
    `- Unpaired rows: ${report.unpaired.total}`,
  ];
  return lines.join("\n");
}

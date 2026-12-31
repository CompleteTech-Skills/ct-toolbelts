import { CATEGORIES, checkIndexEntry, type Category } from "./index-entry.ts";
import type { CategoryReviewWorksheetPair } from "./category-review-worksheet.ts";
import { reportCategoryAgreementByLabel } from "./category-agreement-by-label.ts";
import { reportCategoryReviewSourceAgreement } from "./category-review-source-agreement.ts";

export type CategoryConsensusCoverage = {
  category: Category;
  agreedCount: number;
  singleReviewerCount: number;
  awaitingSecondLabelCount: number;
  agreedListingIds: string[];
  singleReviewerListingIds: string[];
  awaitingSecondLabelListingIds: string[];
  status:
    | "available"
    | "disagreements-only"
    | "awaiting-second-label-only"
    | "mixed"
    | "no-examples";
};

export type CategoryConsensusSiteDependenceReport = {
  categories: Category[];
  agreement: {
    pairedListingCount: number;
    agreedListingCount: number;
    disagreedListingCount: number;
  };
  byCategory: CategoryConsensusCoverage[];
  bySite: {
    site: string;
    categoriesLost: Category[];
  }[];
};

const compare = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

/** Reports independently agreed category examples and their dependence on each source site. */
export function analyzeCategoryConsensusSiteDependence(
  worksheets: CategoryReviewWorksheetPair,
  entries: readonly unknown[],
): CategoryConsensusSiteDependenceReport {
  // This existing report validates blind worksheet identity, fixed categories,
  // complete listing coverage, source attribution, and duplicate submissions.
  const sourceAgreement = reportCategoryReviewSourceAgreement(
    worksheets,
    entries,
  );
  const reviewer1 = new Map(
    worksheets.reviewers.reviewer1.items.map((item) => [
      item.id,
      item.category,
    ]),
  );
  const reviewer2 = new Map(
    worksheets.reviewers.reviewer2.items.map((item) => [
      item.id,
      item.category,
    ]),
  );
  const rows = [...reviewer1.keys()].sort(compare).map((listingId) => ({
    listingId,
    ...(reviewer1.get(listingId)
      ? { reviewer1Category: reviewer1.get(listingId)! }
      : {}),
    ...(reviewer2.get(listingId)
      ? { reviewer2Category: reviewer2.get(listingId)! }
      : {}),
  }));
  const labelAgreement = reportCategoryAgreementByLabel(rows);
  if (
    labelAgreement.overall.pairedListingCount !==
      sourceAgreement.overall.pairedCount ||
    labelAgreement.overall.agreedListingCount !==
      sourceAgreement.overall.agreedCount ||
    labelAgreement.overall.disagreedListingCount !==
      sourceAgreement.overall.disputedCount
  ) {
    throw new Error("category agreement reconciliation failed");
  }

  const agreed = new Map<Category, string[]>();
  const single = new Map<Category, Set<string>>();
  const awaiting = new Map<Category, Set<string>>();
  for (const category of CATEGORIES) {
    agreed.set(category, []);
    single.set(category, new Set());
    awaiting.set(category, new Set());
  }
  for (const row of rows) {
    const first = reviewer1.get(row.listingId) ?? "";
    const second = reviewer2.get(row.listingId) ?? "";
    if (first !== "" && second !== "" && first === second) {
      agreed.get(first)!.push(row.listingId);
      continue;
    }
    const labels = new Set([first, second].filter((value) => value !== ""));
    for (const category of labels) single.get(category)!.add(row.listingId);
    if (labels.size === 1 && (first === "" || second === "")) {
      awaiting.get([...labels][0]!)!.add(row.listingId);
    }
  }

  const byCategory = CATEGORIES.map((category): CategoryConsensusCoverage => {
    const agreedListingIds = agreed.get(category)!;
    const singleReviewerListingIds = [...single.get(category)!].sort(compare);
    const awaitingSecondLabelListingIds = [...awaiting.get(category)!].sort(
      compare,
    );
    let status: CategoryConsensusCoverage["status"];
    if (agreedListingIds.length > 0) status = "available";
    else if (singleReviewerListingIds.length === 0) status = "no-examples";
    else if (
      awaitingSecondLabelListingIds.length === singleReviewerListingIds.length
    ) {
      status = "awaiting-second-label-only";
    } else if (awaitingSecondLabelListingIds.length === 0) {
      status = "disagreements-only";
    } else status = "mixed";
    return {
      category,
      agreedCount: agreedListingIds.length,
      singleReviewerCount: singleReviewerListingIds.length,
      awaitingSecondLabelCount: awaitingSecondLabelListingIds.length,
      agreedListingIds,
      singleReviewerListingIds,
      awaitingSecondLabelListingIds,
      status,
    };
  });

  const entriesById = new Map<string, { sources: string[] }>();
  for (const value of entries) {
    const entry = checkIndexEntry(value);
    entriesById.set(entry.id, {
      sources: [...new Set(entry.sources.value)].sort(compare),
    });
  }
  const sites = new Map<string, Set<string>>();
  for (const [id, entry] of entriesById) {
    for (const site of entry.sources) {
      const ids = sites.get(site) ?? new Set<string>();
      ids.add(id);
      sites.set(site, ids);
    }
  }
  const bySite = [...sites.keys()].sort(compare).map((site) => {
    const excluded = sites.get(site)!;
    const categoriesLost = CATEGORIES.filter((category) => {
      const categoryExamples = agreed.get(category)!;
      return (
        categoryExamples.length > 0 &&
        categoryExamples.every(
          (id) => excluded.has(id) && entriesById.get(id)!.sources.length === 1,
        )
      );
    });
    return { site, categoriesLost };
  });

  return {
    categories: [...CATEGORIES],
    agreement: {
      pairedListingCount: labelAgreement.overall.pairedListingCount,
      agreedListingCount: labelAgreement.overall.agreedListingCount,
      disagreedListingCount: labelAgreement.overall.disagreedListingCount,
    },
    byCategory,
    bySite,
  };
}

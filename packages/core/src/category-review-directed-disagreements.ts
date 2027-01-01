import {
  analyzeCategoryConfusionByKind,
  type ConfusionSampleRef,
  type CategoryConfusionTotals,
} from "./category-confusion-by-kind.ts";
import type { Category } from "./index-entry.ts";

export type DirectedDisagreementListing = {
  id: string;
  name: string;
  reviewer1Reason: string;
  reviewer2Reason: string;
};

export type DirectedDisagreementDirection = {
  from: Category;
  to: Category;
  count: number;
  listings: DirectedDisagreementListing[];
};

export type DirectedDisagreementPair = {
  pairKey: string;
  categories: [Category, Category];
  forward: DirectedDisagreementDirection;
  reverse: DirectedDisagreementDirection;
};

export type CategoryReviewDirectedDisagreementsReport = {
  totals: CategoryConfusionTotals;
  pairs: DirectedDisagreementPair[];
};

function directionListings(
  samples: readonly ConfusionSampleRef[],
): DirectedDisagreementListing[] {
  return samples
    .filter((sample) => sample.reviewer1Category !== sample.reviewer2Category)
    .sort((left, right) =>
      left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
    )
    .map((sample) => ({
      id: sample.id,
      name: sample.name,
      reviewer1Reason: sample.reviewer1Reason,
      reviewer2Reason: sample.reviewer2Reason,
    }));
}

/**
 * Groups paired worksheet disagreements by unordered category pair, while
 * keeping the two reviewer directions and each reviewer's reason separate.
 * Stable listing IDs determine alignment and output ordering; blank or omitted
 * reviews remain represented only in the partial and unreviewed totals.
 */
export function analyzeCategoryReviewDirectedDisagreements(
  entries: readonly unknown[],
  worksheets: unknown,
): CategoryReviewDirectedDisagreementsReport {
  const confusion = analyzeCategoryConfusionByKind(entries, worksheets);
  const pairs: DirectedDisagreementPair[] = confusion.pairs.map((pair) => {
    const [first, second] = pair.categories;
    const forwardSamples = pair.samples.filter(
      (sample) =>
        sample.reviewer1Category === first &&
        sample.reviewer2Category === second,
    );
    const reverseSamples = pair.samples.filter(
      (sample) =>
        sample.reviewer1Category === second &&
        sample.reviewer2Category === first,
    );

    return {
      pairKey: pair.pairKey,
      categories: [...pair.categories],
      forward: {
        from: first,
        to: second,
        count: forwardSamples.length,
        listings: directionListings(forwardSamples),
      },
      reverse: {
        from: second,
        to: first,
        count: reverseSamples.length,
        listings: directionListings(reverseSamples),
      },
    };
  });

  return { totals: confusion.totals, pairs };
}

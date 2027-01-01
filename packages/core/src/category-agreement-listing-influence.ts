import type { Category } from "./index-entry.ts";
import {
  calculateCategoryReviewChanceAdjustment,
  type CategoryReviewChanceAdjustmentReport,
  type CohenKappaUndefinedReason,
  type ReviewerLabelInput,
  type UnpairedCategoryLabel,
} from "./category-review-chance-adjustment.ts";

export type ListingAgreementInfluence = {
  id: string;
  reviewer1Category: Category;
  reviewer2Category: Category;
  agreed: boolean;
  observedAgreementWithout: number | null;
  expectedAgreementWithout: number | null;
  cohenKappaWithout: number | null;
  undefinedReasonWithout: CohenKappaUndefinedReason | null;
  observedAgreementDelta: number | null;
  cohenKappaDelta: number | null;
};

export type AgreementDeltaExtremum = {
  delta: number | null;
  listingIds: string[];
};

export type AgreementChangeSummary = {
  largestUpward: AgreementDeltaExtremum;
  largestDownward: AgreementDeltaExtremum;
};

export type CategoryAgreementListingInfluenceReport = {
  categories: Category[];
  baseline: CategoryReviewChanceAdjustmentReport;
  listings: ListingAgreementInfluence[];
  unpaired: UnpairedCategoryLabel[];
  largestChanges: {
    observedAgreement: AgreementChangeSummary;
    cohenKappa: AgreementChangeSummary;
  };
};

const TIE_TOLERANCE = 1e-12;

const compareCodeUnits = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function computeDelta(
  withoutValue: number | null,
  baselineValue: number | null,
): number | null {
  if (withoutValue === null || baselineValue === null) {
    return null;
  }
  return normalizeZero(withoutValue - baselineValue);
}

function summarizeChanges(
  entries: readonly { id: string; delta: number | null }[],
): AgreementChangeSummary {
  let maxUpward: number | null = null;
  let upwardIds: string[] = [];
  let maxDownward: number | null = null;
  let downwardIds: string[] = [];

  for (const { id, delta } of entries) {
    if (delta === null) {
      continue;
    }

    if (delta > TIE_TOLERANCE) {
      if (maxUpward === null || delta > maxUpward + TIE_TOLERANCE) {
        maxUpward = delta;
        upwardIds = [id];
      } else if (Math.abs(delta - maxUpward) <= TIE_TOLERANCE) {
        upwardIds.push(id);
        if (delta > maxUpward) {
          maxUpward = delta;
        }
      }
    } else if (delta < -TIE_TOLERANCE) {
      if (maxDownward === null || delta < maxDownward - TIE_TOLERANCE) {
        maxDownward = delta;
        downwardIds = [id];
      } else if (Math.abs(delta - maxDownward) <= TIE_TOLERANCE) {
        downwardIds.push(id);
        if (delta < maxDownward) {
          maxDownward = delta;
        }
      }
    }
  }

  upwardIds.sort(compareCodeUnits);
  downwardIds.sort(compareCodeUnits);

  return {
    largestUpward: {
      delta: maxUpward,
      listingIds: upwardIds,
    },
    largestDownward: {
      delta: maxDownward,
      listingIds: downwardIds,
    },
  };
}

/**
 * Pure companion to `calculateCategoryReviewChanceAdjustment` that computes
 * leave-one-out observed agreement and Cohen's kappa for each paired listing,
 * keeping unpaired labels separate and preserving undefined reasons.
 */
export function calculateCategoryAgreementListingInfluence(
  input: ReviewerLabelInput,
): CategoryAgreementListingInfluenceReport {
  const baseline = calculateCategoryReviewChanceAdjustment(input);

  const reviewer1 = new Map<string, Category>(
    input.reviewer1.map((entry) => [entry.id, entry.category]),
  );
  const reviewer2 = new Map<string, Category>(
    input.reviewer2.map((entry) => [entry.id, entry.category]),
  );

  const pairedIds: string[] = [];
  for (const id of reviewer1.keys()) {
    if (reviewer2.has(id)) {
      pairedIds.push(id);
    }
  }
  pairedIds.sort(compareCodeUnits);

  const listings: ListingAgreementInfluence[] = pairedIds.map((id) => {
    const reviewer1Category = reviewer1.get(id)!;
    const reviewer2Category = reviewer2.get(id)!;
    const without = calculateCategoryReviewChanceAdjustment({
      reviewer1: input.reviewer1.filter((entry) => entry.id !== id),
      reviewer2: input.reviewer2.filter((entry) => entry.id !== id),
    });

    return {
      id,
      reviewer1Category,
      reviewer2Category,
      agreed: reviewer1Category === reviewer2Category,
      observedAgreementWithout: without.observedAgreement,
      expectedAgreementWithout: without.expectedAgreement,
      cohenKappaWithout: without.cohenKappa,
      undefinedReasonWithout: without.undefinedReason,
      observedAgreementDelta: computeDelta(
        without.observedAgreement,
        baseline.observedAgreement,
      ),
      cohenKappaDelta: computeDelta(without.cohenKappa, baseline.cohenKappa),
    };
  });

  const unpaired = baseline.unpaired.map((entry) => ({ ...entry }));

  return {
    categories: [...baseline.categories],
    baseline,
    listings,
    unpaired,
    largestChanges: {
      observedAgreement: summarizeChanges(
        listings.map((entry) => ({
          id: entry.id,
          delta: entry.observedAgreementDelta,
        })),
      ),
      cohenKappa: summarizeChanges(
        listings.map((entry) => ({
          id: entry.id,
          delta: entry.cohenKappaDelta,
        })),
      ),
    },
  };
}

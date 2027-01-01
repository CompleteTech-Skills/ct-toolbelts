import { calculateLoadScore, type LoadScoreInput } from "./load-score.ts";
import { calculateMinimumReleaseCount } from "./score-minimum-release-count.ts";

export type RemovalSubstitute = {
  removedIndex: number;
  replacementIndexes: number[];
};

export type RemovalSubstitutesResult =
  | {
      status: "unknown";
      minimumCount: null;
      projectedScore: "unknown";
      substitutes: [];
    }
  | {
      status: "target-met";
      minimumCount: 0;
      projectedScore: string;
      substitutes: [];
    }
  | {
      status: "impossible";
      minimumCount: null;
      projectedScore: string;
      substitutes: [];
    }
  | {
      status: "possible";
      minimumCount: number;
      projectedScore: string;
      substitutes: RemovalSubstitute[];
    };

type DecimalFraction = { num: bigint; den: bigint };

// Interpret a finite non-negative number using its decimal string, including exponents.
function decimalFraction(value: number): DecimalFraction {
  const [mantissa, exponentText] = value.toString().toLowerCase().split("e");
  const [whole, decimal = ""] = mantissa.split(".");
  const exponent = Number(exponentText ?? 0) - decimal.length;
  const digits = BigInt(whole + decimal);
  return exponent >= 0
    ? { num: digits * 10n ** BigInt(exponent), den: 1n }
    : { num: digits, den: 10n ** BigInt(-exponent) };
}

function isDisplayBelowBoundary(
  display: string,
  boundary: DecimalFraction,
): boolean {
  const [whole, fractional = ""] = display.split(".");
  const tenths = BigInt(whole) * 10n + (fractional ? BigInt(fractional) : 0n);
  return tenths * boundary.den < boundary.num * 10n;
}

function scoreWithRemoved(
  input: LoadScoreInput,
  removed: ReadonlySet<number>,
): string {
  return calculateLoadScore({
    ...input,
    items: input.items.map((item, itemIndex) =>
      removed.has(itemIndex) ? { ...item, loaded: false } : item,
    ),
  }).display;
}

function isBelowBoundary(
  input: LoadScoreInput,
  boundary: DecimalFraction,
  removed: ReadonlySet<number>,
): boolean {
  return isDisplayBelowBoundary(scoreWithRemoved(input, removed), boundary);
}

function filterEligible(
  input: LoadScoreInput,
  eligibleItemIndexes: readonly number[],
): number[] {
  const seen = new Set<number>();
  return eligibleItemIndexes.filter((index) => {
    if (
      !Number.isInteger(index) ||
      index < 0 ||
      index >= input.items.length ||
      seen.has(index)
    ) {
      return false;
    }
    seen.add(index);
    const item = input.items[index];
    return (
      item.loaded &&
      !item.resident &&
      item.inContext === undefined &&
      item.residentTokens === undefined &&
      !(item.kind === "tool" && item.definitionInContext === false)
    );
  });
}

function validateRemovedSet(
  itemCount: number,
  eligibleSet: ReadonlySet<number>,
  removedItemIndexes: readonly number[],
): Set<number> {
  const removedSet = new Set<number>();
  for (const index of removedItemIndexes) {
    if (!Number.isInteger(index) || index < 0 || index >= itemCount) {
      throw new RangeError(
        `removedItemIndexes contains an invalid item index: ${String(index)}`,
      );
    }
    if (removedSet.has(index)) {
      throw new RangeError(
        `removedItemIndexes contains duplicate item index: ${index}`,
      );
    }
    if (!eligibleSet.has(index)) {
      throw new RangeError(
        `removedItemIndexes contains an ineligible item index: ${index}`,
      );
    }
    removedSet.add(index);
  }
  return removedSet;
}

/**
 * Given explicitly eligible items and one proposed minimum removal set, report
 * for each removed item which single kept eligible candidate could replace it
 * while keeping the displayed score strictly below `displayedBoundary`.
 *
 * Reuses `calculateLoadScore` and `calculateMinimumReleaseCount`, follows the
 * exact eligibility rules and half-up display boundary semantics, rejects
 * invalid removal sets, and never mutates the input.
 */
export function calculateRemovalSubstitutes(
  input: LoadScoreInput,
  displayedBoundary: number,
  eligibleItemIndexes: readonly number[],
  removedItemIndexes: readonly number[],
): RemovalSubstitutesResult {
  if (!Number.isFinite(displayedBoundary) || displayedBoundary < 0) {
    throw new RangeError("displayedBoundary must be finite and non-negative");
  }
  const boundary = decimalFraction(displayedBoundary);

  const eligible = filterEligible(input, eligibleItemIndexes);
  const eligibleSet = new Set(eligible);
  const removedSet = validateRemovedSet(
    input.items.length,
    eligibleSet,
    removedItemIndexes,
  );

  const minimum = calculateMinimumReleaseCount(
    input,
    displayedBoundary,
    eligible,
  );

  if (minimum.status === "unknown") {
    return {
      status: "unknown",
      minimumCount: null,
      projectedScore: "unknown",
      substitutes: [],
    };
  }

  if (minimum.status === "target-met") {
    if (removedSet.size !== 0) {
      throw new RangeError(
        "removedItemIndexes must be empty when the target is already met",
      );
    }
    return {
      status: "target-met",
      minimumCount: 0,
      projectedScore: minimum.projectedScore,
      substitutes: [],
    };
  }

  if (minimum.status === "impossible") {
    if (removedSet.size !== 0) {
      throw new RangeError(
        "removedItemIndexes must be empty when no removal set can meet the target",
      );
    }
    return {
      status: "impossible",
      minimumCount: null,
      projectedScore: minimum.projectedScore,
      substitutes: [],
    };
  }

  if (removedSet.size !== minimum.count) {
    throw new RangeError(
      `removedItemIndexes must contain exactly ${minimum.count} items`,
    );
  }

  const projectedScore = scoreWithRemoved(input, removedSet);
  if (!isDisplayBelowBoundary(projectedScore, boundary)) {
    throw new RangeError(
      "removedItemIndexes does not put the displayed score strictly below displayedBoundary",
    );
  }

  const keptCandidates = eligible.filter((index) => !removedSet.has(index));
  const keptByTokensDesc = keptCandidates
    .slice()
    .sort((a, b) => input.items[b].tokens - input.items[a].tokens || a - b);

  const cachedReplacementsByTokens = new Map<number, number[]>();

  const substitutes: RemovalSubstitute[] = removedItemIndexes.map(
    (removedIndex) => {
      if (keptByTokensDesc.length === 0) {
        return { removedIndex, replacementIndexes: [] };
      }

      const removedTokens = input.items[removedIndex].tokens;
      const cached = cachedReplacementsByTokens.get(removedTokens);
      if (cached !== undefined) {
        return { removedIndex, replacementIndexes: cached.slice() };
      }

      // Replacing removedIndex with keptByTokensDesc[j] leaves a remaining
      // token total that is non-decreasing with j (so the displayed score is
      // non-decreasing with j). Binary search for the first j that no longer
      // stays strictly below displayedBoundary.
      let lo = 0;
      let hi = keptByTokensDesc.length;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        const swapped = new Set(removedSet);
        swapped.delete(removedIndex);
        swapped.add(keptByTokensDesc[mid]);
        if (isBelowBoundary(input, boundary, swapped)) {
          lo = mid + 1;
        } else {
          hi = mid;
        }
      }

      const allowed = new Set(keptByTokensDesc.slice(0, lo));
      const replacementIndexes = keptCandidates.filter((index) =>
        allowed.has(index),
      );
      cachedReplacementsByTokens.set(removedTokens, replacementIndexes);
      return { removedIndex, replacementIndexes: replacementIndexes.slice() };
    },
  );

  return {
    status: "possible",
    minimumCount: minimum.count,
    projectedScore,
    substitutes,
  };
}

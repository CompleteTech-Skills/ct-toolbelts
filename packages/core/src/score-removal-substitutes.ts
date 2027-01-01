import {
  calculateLoadScore,
  exactLoadScoreRaw,
  type LoadScoreInput,
} from "./load-score.ts";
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

function addFractions(a: DecimalFraction, b: DecimalFraction): DecimalFraction {
  return { num: a.num * b.den + b.num * a.den, den: a.den * b.den };
}

function multiplyFractions(
  a: DecimalFraction,
  b: DecimalFraction,
): DecimalFraction {
  return { num: a.num * b.num, den: a.den * b.den };
}

function subtractFractions(
  a: DecimalFraction,
  b: DecimalFraction,
): DecimalFraction {
  return { num: a.num * b.den - b.num * a.den, den: a.den * b.den };
}

function displayTenths(score: DecimalFraction): bigint {
  return (20n * score.num + score.den) / (2n * score.den);
}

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

function capacityFraction(input: LoadScoreInput): DecimalFraction | null {
  if (input.freeContext !== undefined) {
    let residentTokens = decimalFraction(0);
    for (const item of input.items) {
      if (
        item.resident &&
        (item.inContext !== false || item.residentTokens !== undefined) &&
        (item.loaded || item.resident || item.inContext) &&
        !(item.kind === "tool" && item.definitionInContext === false)
      ) {
        residentTokens = addFractions(
          residentTokens,
          decimalFraction(item.residentTokens ?? item.tokens),
        );
      }
    }
    if (input.residentTokens !== undefined) {
      residentTokens = addFractions(
        residentTokens,
        decimalFraction(input.residentTokens),
      );
    }
    return addFractions(decimalFraction(input.freeContext), residentTokens);
  }
  return input.totalContext === undefined
    ? null
    : decimalFraction(input.totalContext);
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

  const projectedInput = {
    ...input,
    items: input.items.map((item, itemIndex) =>
      removedSet.has(itemIndex) ? { ...item, loaded: false } : item,
    ),
  };
  const projectedScore = calculateLoadScore(projectedInput).display;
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
  const baseRawScore = exactLoadScoreRaw(projectedInput);
  const capacity = capacityFraction(input);
  if (baseRawScore === null || capacity === null || capacity.num === 0n) {
    throw new RangeError("a possible removal plan requires a known score");
  }
  const baseFraction = {
    num: baseRawScore.numerator,
    den: baseRawScore.denominator,
  };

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

      // Each swap changes only the two exchanged token contributions. Reuse
      // the exact remainder score and adjust it by that token delta.
      const removedTokensFraction = decimalFraction(removedTokens);
      const multiplierFraction = decimalFraction(input.multiplier ?? 5);
      const deltaScale = {
        num: 50n * multiplierFraction.num * capacity.den,
        den: multiplierFraction.den * capacity.num,
      };
      let lo = 0;
      let hi = keptByTokensDesc.length;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        const candidateTokensFraction = decimalFraction(
          input.items[keptByTokensDesc[mid]].tokens,
        );
        const tokenDelta = subtractFractions(
          candidateTokensFraction,
          removedTokensFraction,
        );
        const scoreDelta = multiplyFractions(deltaScale, tokenDelta);
        const swappedTenths = displayTenths(
          addFractions(baseFraction, scoreDelta),
        );
        if (swappedTenths * boundary.den < boundary.num * 10n) {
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

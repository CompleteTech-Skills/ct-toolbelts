import {
  calculateUnavoidableRemovals,
  type UnavoidableRemovalsResult,
} from "./score-unavoidable-removals.ts";
import type { LoadScoreInput } from "./load-score.ts";

export type RemovalClassification = "required" | "interchangeable" | "excluded";

export type ReleaseMultiplierSample = {
  multiplier: number;
  result: UnavoidableRemovalsResult;
};

export type ReleaseClassificationChange = {
  index: number;
  from: RemovalClassification;
  to: RemovalClassification;
};

export type ReleaseMultiplierTransition = {
  fromMultiplier: number;
  toMultiplier: number;
  changes: ReleaseClassificationChange[];
};

export type ReleaseOptionsAcrossMultipliers = {
  samples: ReleaseMultiplierSample[];
  transitions: ReleaseMultiplierTransition[];
};

function classifications(
  result: UnavoidableRemovalsResult,
): Map<number, RemovalClassification> {
  const found = new Map<number, RemovalClassification>();
  if (result.status !== "possible") return found;
  for (const index of result.requiredIndexes) found.set(index, "required");
  for (const index of result.interchangeableIndexes)
    found.set(index, "interchangeable");
  for (const index of result.excludedIndexes) found.set(index, "excluded");
  return found;
}

/** Compare minimum-removal classifications for one fixed load and boundary. */
export function calculateReleaseOptionsAcrossMultipliers(
  input: LoadScoreInput,
  displayedBoundary: number,
  eligibleItemIndexes: readonly number[],
  multipliers: readonly number[],
): ReleaseOptionsAcrossMultipliers {
  if (multipliers.length === 0) {
    throw new RangeError("multipliers must contain at least one sample");
  }
  const seen = new Set<number>();
  for (const multiplier of multipliers) {
    if (!Number.isFinite(multiplier) || multiplier < 0) {
      throw new RangeError("multipliers must be finite non-negative numbers");
    }
    if (seen.has(multiplier))
      throw new RangeError("multipliers must be unique");
    seen.add(multiplier);
  }

  const samples = multipliers.map((multiplier) => ({
    multiplier,
    result: calculateUnavoidableRemovals(
      { ...input, multiplier },
      displayedBoundary,
      eligibleItemIndexes,
    ),
  }));
  const transitions = samples.slice(1).map((sample, offset) => {
    const previous = samples[offset];
    const from = classifications(previous.result);
    const to = classifications(sample.result);
    const indexes = [...new Set([...from.keys(), ...to.keys()])].sort(
      (a, b) => a - b,
    );
    return {
      fromMultiplier: previous.multiplier,
      toMultiplier: sample.multiplier,
      changes: indexes.flatMap((index) => {
        const before = from.get(index);
        const after = to.get(index);
        return before !== undefined && after !== undefined && before !== after
          ? [{ index, from: before, to: after }]
          : [];
      }),
    };
  });
  return { samples, transitions };
}

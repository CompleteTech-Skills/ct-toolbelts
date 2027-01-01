import type { LoadScoreInput } from "./load-score.ts";
import {
  compareLoadScoreMultiplierBreakEven,
  type LoadScoreMultiplierBreakEven,
  type LoadScoreMultiplierComparison,
} from "./score-multiplier-break-even.ts";

export type ScoreDisplayMatchMember = {
  multiplier: number;
  display: string;
  /** Raw score order at this sampled multiplier. */
  relation: "a-cheaper" | "b-cheaper" | "equal";
  /** True only when the exact raw scores of both loads are equal. */
  rawEqual: boolean;
};

export type ScoreDisplayMatchRun = {
  /** Sampled multipliers in this consecutive run of equal displayed scores. */
  multipliers: readonly number[];
  /** Matching sample entries in ascending multiplier order, with exact ties distinguished. */
  members: readonly ScoreDisplayMatchMember[];
  /** Sampled multipliers within this run where the exact raw scores are equal. */
  exactTieMultipliers: readonly number[];
  /** First sampled multiplier in this run. */
  firstMultiplier: number;
  /** Last sampled multiplier in this run. */
  lastMultiplier: number;
  /** True when every sampled multiplier in this run is an exact raw tie. */
  allExactTies: boolean;
};

export type ScoreSeparatedDisplayMatches = {
  breakEven: LoadScoreMultiplierBreakEven;
  /**
   * Consecutive runs of sampled multipliers with equal displayed scores.
   * Describes only the supplied samples and makes no claim about unsampled values.
   */
  runs: readonly ScoreDisplayMatchRun[];
  /** True when two or more matching runs are separated by at least one unequal or unknown sample. */
  hasSeparatedMatches: boolean;
  /** Sampled multipliers with unequal or unknown results between the first and last matching run. */
  separatingMultipliers: readonly number[];
  /** Sampled multipliers where either load has unknown capacity. */
  unknownMultipliers: readonly number[];
};

function toMatchMember(
  comparison: LoadScoreMultiplierComparison,
): ScoreDisplayMatchMember {
  if (
    comparison.sameDisplay !== true ||
    comparison.relation === "unknown" ||
    comparison.rawEqual === null
  ) {
    throw new Error("expected a matching comparison with known scores");
  }
  return {
    multiplier: comparison.multiplier,
    display: comparison.aScore.display,
    relation: comparison.relation,
    rawEqual: comparison.rawEqual,
  };
}

function finalizeRun(
  members: readonly ScoreDisplayMatchMember[],
): ScoreDisplayMatchRun {
  const multipliers = members.map((member) => member.multiplier);
  const exactTieMultipliers = members
    .filter((member) => member.rawEqual)
    .map((member) => member.multiplier);
  return {
    multipliers,
    members,
    exactTieMultipliers,
    firstMultiplier: multipliers[0],
    lastMultiplier: multipliers[multipliers.length - 1],
    allExactTies: exactTieMultipliers.length === members.length,
  };
}

/**
 * Group consecutive matching displayed-score samples from a break-even comparison.
 *
 * Results reflect only the caller-supplied sampled multipliers in ascending order
 * and make no claim about unsampled multipliers between or outside those samples.
 */
export function groupConsecutiveDisplayMatches(
  breakEven: LoadScoreMultiplierBreakEven,
): ScoreSeparatedDisplayMatches {
  const sorted = [...breakEven.comparisons].sort(
    (left, right) => left.multiplier - right.multiplier,
  );
  for (let index = 0; index < sorted.length; index += 1) {
    const multiplier = sorted[index].multiplier;
    if (!Number.isFinite(multiplier) || multiplier < 0) {
      throw new RangeError("multipliers must be finite non-negative numbers");
    }
    if (index > 0 && multiplier === sorted[index - 1].multiplier) {
      throw new RangeError("multipliers must be unique");
    }
  }

  const runs: ScoreDisplayMatchRun[] = [];
  const unknownMultipliers: number[] = [];
  let currentMembers: ScoreDisplayMatchMember[] = [];

  for (const comparison of sorted) {
    if (comparison.sameDisplay === null) {
      unknownMultipliers.push(comparison.multiplier);
    }
    if (comparison.sameDisplay === true) {
      currentMembers.push(toMatchMember(comparison));
    } else if (currentMembers.length > 0) {
      runs.push(finalizeRun(currentMembers));
      currentMembers = [];
    }
  }
  if (currentMembers.length > 0) {
    runs.push(finalizeRun(currentMembers));
  }

  const firstRunStart = runs[0]?.firstMultiplier ?? null;
  const lastRunEnd = runs.at(-1)?.lastMultiplier ?? null;
  const separatingMultipliers =
    runs.length > 1 && firstRunStart !== null && lastRunEnd !== null
      ? sorted
          .filter(
            (comparison) =>
              comparison.sameDisplay !== true &&
              comparison.multiplier > firstRunStart &&
              comparison.multiplier < lastRunEnd,
          )
          .map((comparison) => comparison.multiplier)
      : [];

  return {
    breakEven: {
      comparisons: sorted,
      firstMatchingMultiplier: breakEven.firstMatchingMultiplier,
      lastMatchingMultiplier: breakEven.lastMatchingMultiplier,
    },
    runs,
    hasSeparatedMatches: runs.length > 1,
    separatingMultipliers,
    unknownMultipliers,
  };
}

/**
 * Compare two complete loads across caller-selected multipliers and group
 * consecutive samples that share the same displayed score.
 *
 * Results reflect only the supplied multiplier samples and make no claim about
 * unsampled values between or outside them.
 */
export function compareSeparatedDisplayMatches(
  aInput: LoadScoreInput,
  bInput: LoadScoreInput,
  multipliers: readonly number[],
): ScoreSeparatedDisplayMatches {
  const breakEven = compareLoadScoreMultiplierBreakEven(
    aInput,
    bInput,
    multipliers,
  );
  return groupConsecutiveDisplayMatches(breakEven);
}

import {
  calculateScoreJointExpansion,
  type ScoreJointExpansion,
} from "./score-joint-expansion.ts";
import type { LoadScore, LoadScoreInput } from "./load-score.ts";

const LEVELS = ["good", "warning", "slow-down", "strong-warning"] as const;
type HigherLevel = (typeof LEVELS)[number];

export type ScoreExpansionOrderRisk = {
  baseline: LoadScore;
  levels: readonly {
    level: HigherLevel;
    status: "possible" | "impossible" | "unknown";
    earliest: {
      step: number;
      order: readonly ScoreJointExpansion[];
      score: LoadScore;
    } | null;
    latest: {
      step: number;
      order: readonly ScoreJointExpansion[];
      score: LoadScore;
    } | null;
  }[];
};

/** Bounds the first higher displayed-level crossing over every expansion order. */
export function calculateScoreExpansionOrderRisk(
  input: LoadScoreInput,
  expansions: readonly ScoreJointExpansion[],
): ScoreExpansionOrderRisk {
  const ordered = calculateScoreJointExpansion(input, expansions);
  const baseline = ordered.baseline;
  if (baseline.level === null) {
    return {
      baseline,
      levels: LEVELS.slice(1).map((level) => ({
        level,
        status: "unknown",
        earliest: null,
        latest: null,
      })),
    };
  }

  const baselineRank = LEVELS.indexOf(baseline.level);
  const targets = LEVELS.slice(baselineRank + 1);
  const ascending = [...expansions].sort(
    (a, b) =>
      a.additionalTokens - b.additionalTokens || a.itemIndex - b.itemIndex,
  );
  const descending = [...expansions].sort(
    (a, b) =>
      b.additionalTokens - a.additionalTokens || a.itemIndex - b.itemIndex,
  );

  const firstCrossing = (
    order: readonly ScoreJointExpansion[],
    target: HigherLevel,
  ): ScoreExpansionOrderRisk["levels"][number]["earliest"] => {
    for (let step = 1; step <= order.length; step += 1) {
      const score = calculateScoreJointExpansion(
        input,
        order.slice(0, step),
      ).finalScore;
      if (LEVELS.indexOf(score.level ?? "good") >= LEVELS.indexOf(target)) {
        return { step, order, score };
      }
    }
    return null;
  };

  return {
    baseline,
    levels: targets.map((level) => {
      const earliest = firstCrossing(descending, level);
      const latest = firstCrossing(ascending, level);
      if (earliest === null) {
        return { level, status: "impossible", earliest: null, latest: null };
      }
      return { level, status: "possible", earliest, latest };
    }),
  };
}

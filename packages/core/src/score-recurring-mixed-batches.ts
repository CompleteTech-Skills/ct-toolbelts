import {
  calculateLoadScore,
  type LoadItem,
  type LoadScore,
  type LoadScoreInput,
} from "./load-score.ts";
import { DEFAULT_WARNING_THRESHOLDS } from "./score-first-warning-capacity.ts";

export type RecurringMixedBatchCapacity = {
  threshold: (typeof DEFAULT_WARNING_THRESHOLDS)[number];
  status: "possible" | "already-reached" | "unknown" | "no-effect";
  /** Largest number of whole batch repetitions that stays below the threshold. */
  repetitions: number | null;
  /** Score after `repetitions` batches, when a finite below-threshold score exists. */
  lastFittingScore: LoadScore | null;
  /** Score after the next batch, or the baseline when the threshold was reached already. */
  firstCrossingScore: LoadScore | null;
};

function expandedScore(
  initial: LoadScoreInput,
  batch: readonly LoadItem[],
  repetitions: number,
): LoadScore {
  return calculateLoadScore({
    ...initial,
    items: [
      ...initial.items,
      ...Array.from({ length: repetitions }, () =>
        batch.map((item) => ({
          ...item,
          resident: false,
          residentTokens: undefined,
        })),
      ).flat(),
    ],
  });
}

/** Find how many complete repetitions of distinct new mixed items stay below each default warning. */
export function calculateRecurringMixedBatchCapacities(
  initial: LoadScoreInput,
  batch: readonly LoadItem[],
): RecurringMixedBatchCapacity[] {
  const baseline = calculateLoadScore(initial);
  const once = expandedScore(initial, batch, 1);
  const contributes =
    once.itemCount !== baseline.itemCount ||
    once.tokensUsed !== baseline.tokensUsed;

  return DEFAULT_WARNING_THRESHOLDS.map((threshold) => {
    if (
      baseline.itemCount / 2 >= threshold ||
      (baseline.display !== "unknown" && Number(baseline.display) >= threshold)
    ) {
      return {
        threshold,
        status: "already-reached",
        repetitions: null,
        lastFittingScore: null,
        firstCrossingScore: baseline.display === "unknown" ? null : baseline,
      };
    }
    if (baseline.display === "unknown") {
      return {
        threshold,
        status: "unknown",
        repetitions: null,
        lastFittingScore: null,
        firstCrossingScore: null,
      };
    }
    if (!contributes) {
      return {
        threshold,
        status: "no-effect",
        repetitions: null,
        lastFittingScore: baseline,
        firstCrossingScore: null,
      };
    }

    const itemGrowth = once.itemCount - baseline.itemCount;
    // Every visible definition adds at least 0.5 to the score. This bounds
    // the search even when the batch has no token cost.
    let low = 0;
    let high = Math.max(
      1,
      Math.ceil((threshold * 2 - baseline.itemCount) / itemGrowth),
    );
    const scoreAt = (count: number) => expandedScore(initial, batch, count);
    while (Number(scoreAt(high).display) < threshold) high *= 2;
    while (high - low > 1) {
      const middle = low + Math.floor((high - low) / 2);
      if (Number(scoreAt(middle).display) < threshold) low = middle;
      else high = middle;
    }
    return {
      threshold,
      status: "possible",
      repetitions: low,
      lastFittingScore: scoreAt(low),
      firstCrossingScore: scoreAt(high),
    };
  });
}

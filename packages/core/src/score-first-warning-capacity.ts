import { type LoadScoreInput } from "./load-score.ts";
import { prepareLoadScoreCapacity } from "./score-capacity-samples.ts";

export const DEFAULT_WARNING_THRESHOLDS = [25, 50, 75] as const;

export type FirstWarningCapacity = {
  threshold: (typeof DEFAULT_WARNING_THRESHOLDS)[number];
  status: "possible" | "impossible" | "unknown";
  /** Minimum whole total capacity, or minimum whole free space when measured free space was supplied. */
  availableContext: number | null;
};

/** Explain the first whole capacity at which a fixed load displays below each default limit. */
export function calculateFirstWarningCapacities(
  input: LoadScoreInput,
): FirstWarningCapacity[] {
  const prepared = prepareLoadScoreCapacity(input);
  const count = prepared.current.itemCount;
  const hasCapacity = prepared.hasCapacity;
  const results: FirstWarningCapacity[] = [];

  for (const threshold of DEFAULT_WARNING_THRESHOLDS) {
    if (count / 2 >= threshold) {
      results.push({ threshold, status: "impossible", availableContext: null });
      continue;
    }
    if (!hasCapacity) {
      results.push({ threshold, status: "unknown", availableContext: null });
      continue;
    }

    const scoreAt = (capacity: number) => {
      const scored = prepared.scoreAt(capacity);
      return scored.display === "unknown" ? null : Number(scored.display);
    };

    let high = 1;
    while ((scoreAt(high) ?? Infinity) >= threshold) {
      if (high === Number.MAX_SAFE_INTEGER) {
        throw new RangeError("required context capacity exceeds safe integers");
      }
      high = Math.min(high * 2, Number.MAX_SAFE_INTEGER);
    }

    const zeroScore = scoreAt(0);
    let low = zeroScore !== null && zeroScore < threshold ? 0 : 1;
    while (low < high) {
      const middle = low + Math.floor((high - low) / 2);
      if ((scoreAt(middle) ?? Infinity) < threshold) high = middle;
      else low = middle + 1;
    }

    const boundaryScore = scoreAt(low);
    const belowScore = low > 0 ? scoreAt(low - 1) : null;
    if (
      boundaryScore === null ||
      boundaryScore >= threshold ||
      (belowScore !== null && belowScore < threshold)
    ) {
      throw new Error("could not verify the first whole context capacity");
    }
    results.push({ threshold, status: "possible", availableContext: low });
  }

  return results;
}

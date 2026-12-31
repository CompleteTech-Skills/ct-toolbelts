import { calculateLoadScore, type LoadScoreInput } from "./load-score.ts";
import { DEFAULT_WARNING_THRESHOLDS } from "./score-first-warning-capacity.ts";

export type RepeatedItemCapacity = {
  threshold: (typeof DEFAULT_WARNING_THRESHOLDS)[number];
  status: "possible" | "impossible" | "unknown";
  /** Largest number of additional equal-sized tool definitions below the threshold. */
  additionalItems: number | null;
};

/** Count additional equal-sized tools while keeping the measured context fixed. */
export function calculateRepeatedItemCapacities(
  input: LoadScoreInput,
  tokensEach: number,
): RepeatedItemCapacity[] {
  if (!Number.isFinite(tokensEach) || tokensEach < 0) {
    throw new RangeError("tokensEach must be a finite non-negative number");
  }
  const baseline = calculateLoadScore(input);
  if (baseline.display === "unknown") {
    return DEFAULT_WARNING_THRESHOLDS.map((threshold) => ({
      threshold,
      status: baseline.itemCount / 2 >= threshold ? "impossible" : "unknown",
      additionalItems: null,
    }));
  }

  const results: RepeatedItemCapacity[] = [];
  for (const threshold of DEFAULT_WARNING_THRESHOLDS) {
    if (Number(baseline.display) >= threshold) {
      results.push({ threshold, status: "impossible", additionalItems: null });
      continue;
    }

    let additionalItems = 0;
    while (true) {
      const candidateCount = additionalItems + 1;
      const score = calculateLoadScore({
        ...input,
        items: [
          ...input.items,
          ...Array.from({ length: candidateCount }, () => ({
            kind: "tool" as const,
            tokens: tokensEach,
            loaded: true,
          })),
        ],
      });
      if (score.display === "unknown" || Number(score.display) >= threshold) {
        break;
      }
      additionalItems = candidateCount;
    }
    results.push({ threshold, status: "possible", additionalItems });
  }
  return results;
}

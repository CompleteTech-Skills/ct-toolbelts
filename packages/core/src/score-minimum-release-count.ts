import { calculateLoadScore, type LoadScoreInput } from "./load-score.ts";

export type MinimumReleaseResult =
  | { status: "target-met"; count: 0; projectedScore: string }
  | { status: "possible"; count: number; projectedScore: string }
  | { status: "impossible"; count: null; projectedScore: string }
  | { status: "unknown"; count: null; projectedScore: "unknown" };

/**
 * Find the fewest explicitly eligible items whose removal puts the displayed
 * score strictly below the boundary. The caller supplies indexes into input.items.
 * Items retained in context, resident at measurement, or without a tool
 * definition in context cannot be fully removed by this calculation.
 */
export function calculateMinimumReleaseCount(
  input: LoadScoreInput,
  displayedBoundary: number,
  eligibleItemIndexes: readonly number[],
): MinimumReleaseResult {
  if (!Number.isFinite(displayedBoundary) || displayedBoundary < 0) {
    throw new RangeError("displayedBoundary must be finite and non-negative");
  }

  const baseline = calculateLoadScore(input);
  if (baseline.display === "unknown") {
    return { status: "unknown", count: null, projectedScore: "unknown" };
  }
  if (Number(baseline.display) < displayedBoundary) {
    return {
      status: "target-met",
      count: 0,
      projectedScore: baseline.display,
    };
  }

  const seen = new Set<number>();
  const eligible = eligibleItemIndexes
    .filter((index) => {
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
    })
    .sort((a, b) => input.items[b].tokens - input.items[a].tokens || a - b);

  const removed = new Set<number>();
  let projectedScore = baseline.display;
  for (const index of eligible) {
    removed.add(index);
    projectedScore = calculateLoadScore({
      ...input,
      items: input.items.map((item, itemIndex) =>
        removed.has(itemIndex) ? { ...item, loaded: false } : item,
      ),
    }).display;
    if (Number(projectedScore) < displayedBoundary) {
      return { status: "possible", count: removed.size, projectedScore };
    }
  }

  return { status: "impossible", count: null, projectedScore };
}

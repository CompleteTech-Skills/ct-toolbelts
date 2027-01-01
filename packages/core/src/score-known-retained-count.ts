import {
  calculateLoadScore,
  type LoadScore,
  type LoadScoreInput,
} from "./load-score.ts";

export type KnownRetainedCountInput = LoadScoreInput & {
  /** Unloaded items that may account for the known retained count. */
  eligibleItemIndexes: readonly number[];
  /** Exact number of eligible items whose text remains in context. */
  retainedCount: number;
};

export type KnownRetainedCountBound = {
  score: LoadScore;
  /** Selected indexes in ascending order. */
  itemIndexes: number[];
};

export type KnownRetainedCountBounds = {
  minimum: KnownRetainedCountBound;
  maximum: KnownRetainedCountBound;
};

/** Compare score bounds when the retained item count is known but identities are not. */
export function calculateKnownRetainedCountBounds(
  input: KnownRetainedCountInput,
): KnownRetainedCountBounds {
  const seen = new Set<number>();
  const eligibleItemIndexes: number[] = [];

  for (const index of input.eligibleItemIndexes) {
    if (
      !Number.isInteger(index) ||
      index < 0 ||
      index >= input.items.length ||
      seen.has(index)
    ) {
      throw new RangeError(
        "eligible item indexes must be unique valid item indexes",
      );
    }
    seen.add(index);

    const item = input.items[index];
    if (
      item.loaded ||
      item.inContext !== undefined ||
      item.resident ||
      item.residentTokens !== undefined
    ) {
      throw new RangeError(
        "eligible item indexes must identify unloaded items with unknown retention",
      );
    }
    // A tool whose definition is absent cannot be retained in context.
    if (item.kind === "tool" && item.definitionInContext === false) continue;
    eligibleItemIndexes.push(index);
  }

  if (
    !Number.isSafeInteger(input.retainedCount) ||
    input.retainedCount < 0 ||
    input.retainedCount > eligibleItemIndexes.length
  ) {
    throw new RangeError(
      "retainedCount must be an integer within the eligible item count",
    );
  }

  const bySize = (a: number, b: number): number =>
    input.items[a].tokens - input.items[b].tokens || a - b;
  const minimumIndexes = [...eligibleItemIndexes]
    .sort(bySize)
    .slice(0, input.retainedCount)
    .sort((a, b) => a - b);
  const maximumIndexes = [...eligibleItemIndexes]
    .sort((a, b) => bySize(b, a))
    .slice(0, input.retainedCount)
    .sort((a, b) => a - b);

  const eligible = new Set(eligibleItemIndexes);
  const scoreAt = (selected: readonly number[]): LoadScore => {
    const retained = new Set(selected);
    return calculateLoadScore({
      ...input,
      items: input.items.map((item, index) =>
        eligible.has(index)
          ? { ...item, inContext: retained.has(index) }
          : item,
      ),
    });
  };

  return {
    minimum: { score: scoreAt(minimumIndexes), itemIndexes: minimumIndexes },
    maximum: { score: scoreAt(maximumIndexes), itemIndexes: maximumIndexes },
  };
}

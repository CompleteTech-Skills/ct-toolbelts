import {
  calculateLoadScore,
  type LoadItem,
  type LoadScore,
  type LoadScoreInput,
} from "./load-score.ts";

export type RetentionUncertaintyInput = LoadScoreInput & {
  /** Indexes in items whose unloaded text may or may not remain in context. */
  uncertainItemIndexes?: readonly number[];
};

export type RetentionUncertaintyComparison = {
  /** Score when none of the selected unloaded items remain in context. */
  noneRetained: LoadScore;
  /** Score when every selected unloaded item remains in context. */
  allRetained: LoadScore;
  /** Whether the score levels shown at the two endpoints differ. */
  levelsDiffer: boolean;
};

/** Validate uncertain item indexes and return the deduplicated set. */
export function validateUncertainItemIndexes(
  items: readonly LoadItem[],
  indexes: readonly number[],
): Set<number> {
  const uncertain = new Set<number>();

  for (const index of indexes) {
    if (!Number.isInteger(index) || index < 0 || index >= items.length) {
      throw new RangeError(
        "uncertain item indexes must identify items in the snapshot",
      );
    }
    if (uncertain.has(index)) {
      throw new RangeError("uncertain item indexes must be unique");
    }
    uncertain.add(index);

    const item = items[index];
    if (
      item.loaded ||
      item.inContext === true ||
      (item.resident && item.inContext !== false)
    ) {
      throw new RangeError(
        "uncertain item indexes must identify an unloaded item whose retention is unknown",
      );
    }
  }

  return uncertain;
}

/** Project a snapshot onto one uncertain-retention endpoint while preserving measured resident tokens. */
export function projectRetentionEndpoint(
  input: LoadScoreInput,
  uncertain: ReadonlySet<number>,
  retained: boolean,
): LoadScoreInput {
  return {
    ...input,
    items: input.items.map((item, index) => {
      if (!uncertain.has(index)) return item;
      return {
        ...item,
        inContext: retained,
        ...(item.resident && item.residentTokens === undefined
          ? {
              residentTokens:
                item.kind === "tool" && item.definitionInContext === false
                  ? 0
                  : item.tokens,
            }
          : {}),
      };
    }),
  };
}

/** Compare the score bounds caused by uncertain retention after unload. */
export function compareRetentionUncertainty(
  input: RetentionUncertaintyInput,
): RetentionUncertaintyComparison {
  const uncertain = validateUncertainItemIndexes(
    input.items,
    input.uncertainItemIndexes ?? [],
  );

  const noneRetained = calculateLoadScore(
    projectRetentionEndpoint(input, uncertain, false),
  );
  const allRetained = calculateLoadScore(
    projectRetentionEndpoint(input, uncertain, true),
  );
  return {
    noneRetained,
    allRetained,
    levelsDiffer: noneRetained.level !== allRetained.level,
  };
}

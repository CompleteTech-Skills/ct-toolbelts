import {
  calculateMinimumReleaseCount,
  type MinimumReleaseResult,
} from "./score-minimum-release-count.ts";
import {
  calculateLoadScore,
  type LoadScore,
  type LoadScoreInput,
} from "./load-score.ts";

export type ReleaseRetentionEnvelopeInput = LoadScoreInput & {
  displayedBoundary: number;
  /** Unloaded items whose text may or may not remain in context. */
  uncertainItemIndexes: readonly number[];
  /** Newly loaded items that may be proposed for release. */
  eligibleItemIndexes: readonly number[];
};

export type ReleaseRetentionEndpoint = {
  score: LoadScore;
  minimumRelease: MinimumReleaseResult;
};

export type ReleaseRetentionEnvelope = {
  noneRetained: ReleaseRetentionEndpoint;
  allRetained: ReleaseRetentionEndpoint;
};

/** Compute minimum eligible releases at each uncertain-retention endpoint. */
export function calculateReleaseRetentionEnvelope(
  input: ReleaseRetentionEnvelopeInput,
): ReleaseRetentionEnvelope {
  const uncertain = new Set<number>();
  for (const index of input.uncertainItemIndexes) {
    if (
      !Number.isInteger(index) ||
      index < 0 ||
      index >= input.items.length ||
      uncertain.has(index)
    ) {
      throw new RangeError(
        "uncertain item indexes must be unique valid indexes",
      );
    }
    uncertain.add(index);
  }

  for (const index of input.eligibleItemIndexes) {
    if (uncertain.has(index)) {
      throw new RangeError(
        "uncertain and eligible item indexes must be disjoint",
      );
    }
  }

  const endpoint = (retained: boolean): ReleaseRetentionEndpoint => {
    const projected: LoadScoreInput = {
      ...input,
      items: input.items.map((item, index) =>
        uncertain.has(index)
          ? {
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
            }
          : item,
      ),
    };
    return {
      score: calculateLoadScore(projected),
      minimumRelease: calculateMinimumReleaseCount(
        projected,
        input.displayedBoundary,
        input.eligibleItemIndexes,
      ),
    };
  };

  return {
    noneRetained: endpoint(false),
    allRetained: endpoint(true),
  };
}

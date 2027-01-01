import {
  calculateMinimumReleaseCount,
  type MinimumReleaseResult,
} from "./score-minimum-release-count.ts";
import {
  calculateLoadScore,
  type LoadScore,
  type LoadScoreInput,
} from "./load-score.ts";
import {
  projectRetentionEndpoint,
  validateUncertainItemIndexes,
} from "./score-retention-uncertainty.ts";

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
  const uncertain = validateUncertainItemIndexes(
    input.items,
    input.uncertainItemIndexes,
  );

  for (const index of input.eligibleItemIndexes) {
    if (uncertain.has(index)) {
      throw new RangeError(
        "uncertain and eligible item indexes must be disjoint",
      );
    }
  }

  const endpoint = (retained: boolean): ReleaseRetentionEndpoint => {
    const projected = projectRetentionEndpoint(input, uncertain, retained);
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

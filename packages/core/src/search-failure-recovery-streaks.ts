import type { SearchAllResult, SkippedSource } from "./parallel-search.ts";

export type SearchFailureRecoveryOutcome =
  | {
      readonly kind: "answered";
      readonly resultCount: number;
      readonly more: boolean;
    }
  | { readonly kind: "failed"; readonly failure: SkippedSource };

export type SearchFailureRecoverySource = {
  readonly source: string;
  readonly latestOutcome: SearchFailureRecoveryOutcome;
  readonly consecutiveFailures: number;
  readonly failureReasons: readonly SkippedSource["reason"][];
};

export type SearchFailureRecoveryHistory = {
  readonly sources: readonly SearchFailureRecoverySource[];
};

/** Summarizes completed attempts independently for each supplied query history. */
export function summarizeSearchFailureRecoveryStreaks<R>(
  histories: readonly (readonly SearchAllResult<R>[])[],
): SearchFailureRecoveryHistory[] {
  return histories.map((attempts) => {
    const states = new Map<
      string,
      {
        latestOutcome: SearchFailureRecoveryOutcome;
        failureReasons: SkippedSource["reason"][];
      }
    >();

    for (const attempt of attempts) {
      for (const found of attempt.found) {
        states.set(found.source, {
          latestOutcome: {
            kind: "answered",
            resultCount: found.results.length,
            more: found.more,
          },
          failureReasons: [],
        });
      }

      for (const failure of attempt.skipped) {
        const state = states.get(failure.source);
        const failureReasons = state?.failureReasons ?? [];
        states.set(failure.source, {
          latestOutcome: { kind: "failed", failure: { ...failure } },
          failureReasons: [...failureReasons, failure.reason],
        });
      }
    }

    return {
      sources: [...states].map(([source, state]) => ({
        source,
        latestOutcome: state.latestOutcome,
        consecutiveFailures: state.failureReasons.length,
        failureReasons: state.failureReasons,
      })),
    };
  });
}

import type { FoundSource, SearchAllResult } from "./parallel-search.ts";

export type SearchRetryRecoveryObservation<R> =
  | { attempt: number; status: "omitted" }
  | { attempt: number; status: "skipped"; reason: string }
  | {
      attempt: number;
      status: "answered";
      empty: boolean;
      results: R[];
      more: boolean;
    };

export type SearchRetryEmptyRecovery<R> = {
  source: string;
  firstSkippedAttempt: number;
  firstAnswer?: Extract<
    SearchRetryRecoveryObservation<R>,
    { status: "answered" }
  >;
  firstNonemptyAnswer?: Extract<
    SearchRetryRecoveryObservation<R>,
    { status: "answered" }
  >;
  history: SearchRetryRecoveryObservation<R>[];
};

/** Summarize how sources skipped in any snapshot answer across later snapshots. */
export function compareSearchRetryEmptyRecoveries<R>(
  snapshots: readonly SearchAllResult<R>[],
): SearchRetryEmptyRecovery<R>[] {
  const recoveries = new Map<string, SearchRetryEmptyRecovery<R>>();

  for (let attempt = 0; attempt < snapshots.length; attempt++) {
    const snapshot = snapshots[attempt]!;
    const skippedBySource = new Map<string, string>();
    for (const skipped of snapshot.skipped) {
      const source = skipped.source;
      if (skippedBySource.has(source)) continue;
      skippedBySource.set(source, skipped.reason);
      if (!recoveries.has(source)) {
        recoveries.set(source, {
          source,
          firstSkippedAttempt: attempt,
          history: [],
        });
      }
    }

    if (recoveries.size === 0) continue;

    const foundBySource = new Map<string, FoundSource<R>>();
    for (const found of snapshot.found) {
      const source = found.source;
      if (
        recoveries.has(source) &&
        !skippedBySource.has(source) &&
        !foundBySource.has(source)
      ) {
        foundBySource.set(source, found);
      }
    }

    for (const [source, recovery] of recoveries) {
      const reason = skippedBySource.get(source);
      if (reason !== undefined) {
        recovery.history.push({ attempt, status: "skipped", reason });
        continue;
      }

      const found = foundBySource.get(source);
      if (found === undefined) {
        recovery.history.push({ attempt, status: "omitted" });
        continue;
      }

      const results = found.results;
      const answer = {
        attempt,
        status: "answered" as const,
        empty: results.length === 0,
        results: [...results],
        more: found.more,
      };
      recovery.history.push(answer);
      recovery.firstAnswer ??= answer;
      if (!answer.empty) recovery.firstNonemptyAnswer ??= answer;
    }
  }

  return [...recoveries.values()].map(
    ({
      source,
      firstSkippedAttempt,
      firstAnswer,
      firstNonemptyAnswer,
      history,
    }) => ({
      source,
      firstSkippedAttempt,
      ...(firstAnswer === undefined ? {} : { firstAnswer }),
      ...(firstNonemptyAnswer === undefined ? {} : { firstNonemptyAnswer }),
      history,
    }),
  );
}

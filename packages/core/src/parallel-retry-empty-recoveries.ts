import type { SearchAllResult } from "./parallel-search.ts";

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
  const firstSkipped = new Map<string, number>();
  for (const [attempt, snapshot] of snapshots.entries()) {
    for (const skipped of snapshot.skipped) {
      if (!firstSkipped.has(skipped.source)) {
        firstSkipped.set(skipped.source, attempt);
      }
    }
  }

  return [...firstSkipped].map(([source, firstSkippedAttempt]) => {
    const history: SearchRetryRecoveryObservation<R>[] = [];
    let firstAnswer: SearchRetryEmptyRecovery<R>["firstAnswer"];
    let firstNonemptyAnswer: SearchRetryEmptyRecovery<R>["firstNonemptyAnswer"];

    for (
      let attempt = firstSkippedAttempt;
      attempt < snapshots.length;
      attempt++
    ) {
      const snapshot = snapshots[attempt]!;
      const skipped = snapshot.skipped.find((entry) => entry.source === source);
      if (skipped) {
        history.push({ attempt, status: "skipped", reason: skipped.reason });
        continue;
      }

      const found = snapshot.found.find((entry) => entry.source === source);
      if (!found) {
        history.push({ attempt, status: "omitted" });
        continue;
      }

      const answer = {
        attempt,
        status: "answered" as const,
        empty: found.results.length === 0,
        results: [...found.results],
        more: found.more,
      };
      history.push(answer);
      firstAnswer ??= answer;
      if (!answer.empty) firstNonemptyAnswer ??= answer;
    }

    return {
      source,
      firstSkippedAttempt,
      ...(firstAnswer === undefined ? {} : { firstAnswer }),
      ...(firstNonemptyAnswer === undefined ? {} : { firstNonemptyAnswer }),
      history,
    };
  });
}

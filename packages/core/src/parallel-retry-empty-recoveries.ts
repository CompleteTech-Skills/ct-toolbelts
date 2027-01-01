import type { SearchAllResult } from "./parallel-search.ts";
import { indexRetryAttempts } from "./retry-attempt-outcomes.ts";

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
  const indexed = indexRetryAttempts(snapshots);
  const firstSkipped = new Map<string, number>();
  for (const [attempt, entry] of indexed.entries()) {
    for (const source of entry.skippedSources) {
      if (!firstSkipped.has(source)) {
        firstSkipped.set(source, attempt);
      }
    }
  }

  return [...firstSkipped].map(([source, firstSkippedAttempt]) => {
    const history: SearchRetryRecoveryObservation<R>[] = [];
    let firstAnswer: SearchRetryEmptyRecovery<R>["firstAnswer"];
    let firstNonemptyAnswer: SearchRetryEmptyRecovery<R>["firstNonemptyAnswer"];

    for (
      let attempt = firstSkippedAttempt;
      attempt < indexed.length;
      attempt++
    ) {
      const outcome = indexed[attempt]!.outcomes.get(source);
      if (!outcome) {
        history.push({ attempt, status: "omitted" });
        continue;
      }
      if (outcome.status === "skipped") {
        history.push({ attempt, status: "skipped", reason: outcome.reason });
        continue;
      }

      const answer = {
        attempt,
        status: "answered" as const,
        empty: outcome.results.length === 0,
        results: [...outcome.results],
        more: outcome.more,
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

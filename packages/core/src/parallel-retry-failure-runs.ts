import type { SearchAllResult, SkippedSource } from "./parallel-search.ts";

export type ParallelRetryFailureReasonRun = {
  readonly reason: SkippedSource["reason"];
  readonly firstAttempt: number;
  readonly lastAttempt: number;
};

export type ParallelRetryFailureStretch = {
  readonly firstAttempt: number;
  readonly lastAttempt: number;
  readonly endedBySuccess: boolean;
  readonly reasonRuns: readonly ParallelRetryFailureReasonRun[];
};

export type ParallelRetryFailureRuns = {
  readonly source: string;
  readonly stretches: readonly ParallelRetryFailureStretch[];
};

type MutableReasonRun = {
  reason: SkippedSource["reason"];
  firstAttempt: number;
  lastAttempt: number;
};

type MutableStretch = {
  firstAttempt: number;
  lastAttempt: number;
  endedBySuccess: boolean;
  reasonRuns: MutableReasonRun[];
};

/** Projects ordered reports into uninterrupted skipped stretches per source. */
export function summarizeParallelRetryFailureRuns<R>(
  attempts: readonly SearchAllResult<R>[],
): ParallelRetryFailureRuns[] {
  const sources: string[] = [];
  const knownSources = new Set<string>();
  for (const attempt of attempts) {
    for (const source of [
      ...attempt.found.map(({ source }) => source),
      ...attempt.skipped.map(({ source }) => source),
    ]) {
      if (knownSources.has(source)) continue;
      knownSources.add(source);
      sources.push(source);
    }
  }

  return sources.flatMap((source) => {
    const stretches: MutableStretch[] = [];
    let active: MutableStretch | undefined;

    const finish = (endedBySuccess: boolean) => {
      if (!active) return;
      active.endedBySuccess = endedBySuccess;
      stretches.push(active);
      active = undefined;
    };

    attempts.forEach((attempt, index) => {
      const position = index + 1;
      const failure = attempt.skipped.find((entry) => entry.source === source);
      if (failure) {
        if (!active) {
          active = {
            firstAttempt: position,
            lastAttempt: position,
            endedBySuccess: false,
            reasonRuns: [
              {
                reason: failure.reason,
                firstAttempt: position,
                lastAttempt: position,
              },
            ],
          };
          return;
        }

        active.lastAttempt = position;
        const lastReasonRun = active.reasonRuns.at(-1)!;
        if (lastReasonRun.reason === failure.reason) {
          lastReasonRun.lastAttempt = position;
        } else {
          active.reasonRuns.push({
            reason: failure.reason,
            firstAttempt: position,
            lastAttempt: position,
          });
        }
        return;
      }

      if (attempt.found.some((entry) => entry.source === source)) {
        finish(true);
      } else {
        finish(false);
      }
    });
    finish(false);

    return stretches.length === 0 ? [] : [{ source, stretches }];
  });
}

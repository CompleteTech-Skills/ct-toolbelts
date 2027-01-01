import type { SearchAllResult, SkippedSource } from "./parallel-search.ts";
import { indexRetryAttempts } from "./retry-attempt-outcomes.ts";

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
  const indexed = indexRetryAttempts(attempts);
  const sources: string[] = [];
  const knownSources = new Set<string>();
  for (const entry of indexed) {
    for (const source of [...entry.foundSources, ...entry.skippedSources]) {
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

    indexed.forEach((entry, index) => {
      const position = index + 1;
      const outcome = entry.outcomes.get(source);
      if (outcome?.status === "skipped") {
        if (!active) {
          active = {
            firstAttempt: position,
            lastAttempt: position,
            endedBySuccess: false,
            reasonRuns: [
              {
                reason: outcome.reason,
                firstAttempt: position,
                lastAttempt: position,
              },
            ],
          };
          return;
        }

        active.lastAttempt = position;
        const lastReasonRun = active.reasonRuns.at(-1)!;
        if (lastReasonRun.reason === outcome.reason) {
          lastReasonRun.lastAttempt = position;
        } else {
          active.reasonRuns.push({
            reason: outcome.reason,
            firstAttempt: position,
            lastAttempt: position,
          });
        }
        return;
      }

      if (outcome?.status === "found") {
        finish(true);
      } else {
        finish(false);
      }
    });
    finish(false);

    return stretches.length === 0 ? [] : [{ source, stretches }];
  });
}

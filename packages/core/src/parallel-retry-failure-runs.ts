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

type SourceState = {
  stretches: MutableStretch[];
  active: MutableStretch | undefined;
  lastAttempt: number;
};

function getOrCreateState(
  states: Map<string, SourceState>,
  source: string,
): SourceState {
  let state = states.get(source);
  if (!state) {
    state = { stretches: [], active: undefined, lastAttempt: 0 };
    states.set(source, state);
  }
  return state;
}

function finishStretch(state: SourceState, endedBySuccess: boolean): void {
  if (!state.active) return;
  state.active.endedBySuccess = endedBySuccess;
  state.stretches.push(state.active);
  state.active = undefined;
}

/** Projects ordered reports into uninterrupted skipped stretches per source. */
export function summarizeParallelRetryFailureRuns<R>(
  attempts: readonly SearchAllResult<R>[],
): ParallelRetryFailureRuns[] {
  const states = new Map<string, SourceState>();

  for (let index = 0; index < attempts.length; index += 1) {
    const attempt = attempts[index];
    const position = index + 1;
    const foundEntries = attempt.found;
    const skippedEntries = attempt.skipped;

    // Register found sources before skipped sources to preserve first appearance order.
    for (let i = 0; i < foundEntries.length; i += 1) {
      getOrCreateState(states, foundEntries[i].source);
    }

    for (let i = 0; i < skippedEntries.length; i += 1) {
      const entry = skippedEntries[i];
      const state = getOrCreateState(states, entry.source);
      if (state.lastAttempt === position) continue;

      if (state.active && state.lastAttempt !== position - 1) {
        finishStretch(state, false);
      }

      state.lastAttempt = position;
      if (!state.active) {
        state.active = {
          firstAttempt: position,
          lastAttempt: position,
          endedBySuccess: false,
          reasonRuns: [
            {
              reason: entry.reason,
              firstAttempt: position,
              lastAttempt: position,
            },
          ],
        };
        continue;
      }

      state.active.lastAttempt = position;
      const lastReasonRun = state.active.reasonRuns.at(-1)!;
      if (lastReasonRun.reason === entry.reason) {
        lastReasonRun.lastAttempt = position;
      } else {
        state.active.reasonRuns.push({
          reason: entry.reason,
          firstAttempt: position,
          lastAttempt: position,
        });
      }
    }

    for (let i = 0; i < foundEntries.length; i += 1) {
      const state = states.get(foundEntries[i].source)!;
      if (state.lastAttempt === position) continue;

      if (state.active) {
        finishStretch(state, state.lastAttempt === position - 1);
      }
      state.lastAttempt = position;
    }
  }

  const results: ParallelRetryFailureRuns[] = [];
  for (const [source, state] of states) {
    finishStretch(state, false);
    if (state.stretches.length > 0) {
      results.push({ source, stretches: state.stretches });
    }
  }
  return results;
}

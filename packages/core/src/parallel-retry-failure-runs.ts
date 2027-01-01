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
  lastFoundAttempt: number;
  lastSkippedAttempt: number;
};

function getOrCreateState(
  states: Map<string, SourceState>,
  source: string,
): SourceState {
  let state = states.get(source);
  if (!state) {
    state = {
      stretches: [],
      active: undefined,
      lastFoundAttempt: 0,
      lastSkippedAttempt: 0,
    };
    states.set(source, state);
  }
  return state;
}

/** Projects ordered reports into uninterrupted skipped stretches per source. */
export function summarizeParallelRetryFailureRuns<R>(
  attempts: readonly SearchAllResult<R>[],
): ParallelRetryFailureRuns[] {
  const states = new Map<string, SourceState>();
  const activeSources = new Set<SourceState>();

  for (let index = 0; index < attempts.length; index += 1) {
    const position = index + 1;
    const attempt = attempts[index]!;

    for (const entry of attempt.found) {
      const state = getOrCreateState(states, entry.source);
      state.lastFoundAttempt = position;
    }

    for (const entry of attempt.skipped) {
      const state = getOrCreateState(states, entry.source);
      if (state.lastSkippedAttempt === position) continue;
      state.lastSkippedAttempt = position;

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
        activeSources.add(state);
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

    for (const state of activeSources) {
      if (state.lastSkippedAttempt === position) continue;
      const active = state.active!;
      active.endedBySuccess = state.lastFoundAttempt === position;
      state.stretches.push(active);
      state.active = undefined;
      activeSources.delete(state);
    }
  }

  for (const state of activeSources) {
    const active = state.active!;
    active.endedBySuccess = false;
    state.stretches.push(active);
    state.active = undefined;
  }
  activeSources.clear();

  const result: ParallelRetryFailureRuns[] = [];
  for (const [source, state] of states) {
    if (state.stretches.length > 0) {
      result.push({ source, stretches: state.stretches });
    }
  }
  return result;
}

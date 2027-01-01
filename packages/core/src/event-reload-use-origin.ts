import { buildLoadUseRoundMatrix } from "./event-load-use-round-matrix.ts";
import {
  summarizeUnusedLoadHistory,
  type UnusedLoadLifetime,
} from "./event-unused-load-history.ts";
import type { LoadCause, SessionEvent } from "./session-events.ts";

export type ReloadUseTransitionBucket = {
  readonly previousCause: LoadCause;
  readonly currentCause: LoadCause;
  readonly previousUsed: boolean;
  readonly currentUsed: boolean;
  readonly total: number;
  readonly completedUsed: number;
  readonly completedUnused: number;
  readonly openUsed: number;
  readonly openUnused: number;
};

export type ReloadUseOriginCounts = {
  readonly user: number;
  readonly automatic: number;
};

export type ReloadUseOriginTotals = {
  readonly totalLifetimes: number;
  readonly initialLifetimes: number;
  readonly transitionCount: number;
  readonly firstUseAfterUser: number;
  readonly firstUseAfterAutomatic: number;
  readonly firstUseInInitial: number;
  readonly completedUsed: number;
  readonly completedUnused: number;
  readonly openUsed: number;
  readonly openUnused: number;
  readonly usedTotal: number;
};

export type ReloadUseMatrixReconciliation = {
  readonly totalLoads: number;
  readonly usedTotal: number;
  readonly unloadedUsed: number;
  readonly openUsed: number;
  readonly unloadedUnused: number;
  readonly openUnused: number;
  readonly matches: boolean;
};

export type ReloadUseOriginSummary = {
  readonly completedRounds: number;
  readonly currentRound: number;
  readonly unfinishedRound: boolean;
  readonly transitions: readonly ReloadUseTransitionBucket[];
  readonly firstUseByPreviousCause: ReloadUseOriginCounts;
  readonly firstUseByCurrentCause: ReloadUseOriginCounts;
  readonly totals: ReloadUseOriginTotals;
  readonly matrixReconciliation: ReloadUseMatrixReconciliation;
};

type MutableBucket = {
  previousCause: LoadCause;
  currentCause: LoadCause;
  previousUsed: boolean;
  currentUsed: boolean;
  total: number;
  completedUsed: number;
  completedUnused: number;
  openUsed: number;
  openUnused: number;
};

const causeOrder: Readonly<Record<LoadCause, number>> = {
  user: 0,
  automatic: 1,
};

function itemKey(lifetime: UnusedLoadLifetime): string {
  return `${lifetime.item.kind}\0${lifetime.item.id}`;
}

/**
 * Summarize whether a first use in a reloaded load lifetime follows a previous
 * user load or an automatic reload of the same item (`kind` + `id`).
 *
 * Adjacent lifetimes from `summarizeUnusedLoadHistory` are joined by item kind
 * and identifier in append order, preserving repeated loads within an active
 * lifetime as a single lifetime. Transitions are grouped by previous cause,
 * current cause, and whether each lifetime saw use, keeping unfinished (open)
 * lifetimes separate from completed unused ones and reconciling totals against
 * `buildLoadUseRoundMatrix`.
 *
 * Output contains aggregate counts only: no item IDs, item kinds, timestamps,
 * or conversation text.
 */
export function summarizeReloadUseOrigin(
  events: readonly SessionEvent[],
): ReloadUseOriginSummary {
  const history = summarizeUnusedLoadHistory(events);
  const matrix = buildLoadUseRoundMatrix(events);

  const previousByItem = new Map<string, UnusedLoadLifetime>();
  const bucketMap = new Map<string, MutableBucket>();

  let initialLifetimes = 0;
  let transitionCount = 0;
  let firstUseAfterUser = 0;
  let firstUseAfterAutomatic = 0;
  let firstUseInInitial = 0;
  let firstUseCurrentUser = 0;
  let firstUseCurrentAutomatic = 0;
  let completedUsed = 0;
  let completedUnused = 0;
  let openUsed = 0;
  let openUnused = 0;

  for (const current of history.lifetimes) {
    const key = itemKey(current);
    const previous = previousByItem.get(key);
    const currentUsed = current.usedRound !== null;

    if (current.outcome === "used") {
      completedUsed += 1;
    } else if (current.outcome === "unloaded-unused") {
      completedUnused += 1;
    } else if (current.outcome === "open-used") {
      openUsed += 1;
    } else {
      openUnused += 1;
    }

    if (!previous) {
      initialLifetimes += 1;
      if (currentUsed) {
        firstUseInInitial += 1;
      }
    } else {
      transitionCount += 1;
      const previousUsed = previous.usedRound !== null;
      const bucketKey = `${previous.cause}\0${current.cause}\0${previousUsed ? 1 : 0}\0${currentUsed ? 1 : 0}`;
      let bucket = bucketMap.get(bucketKey);
      if (!bucket) {
        bucket = {
          previousCause: previous.cause,
          currentCause: current.cause,
          previousUsed,
          currentUsed,
          total: 0,
          completedUsed: 0,
          completedUnused: 0,
          openUsed: 0,
          openUnused: 0,
        };
        bucketMap.set(bucketKey, bucket);
      }

      bucket.total += 1;
      if (current.outcome === "used") {
        bucket.completedUsed += 1;
      } else if (current.outcome === "unloaded-unused") {
        bucket.completedUnused += 1;
      } else if (current.outcome === "open-used") {
        bucket.openUsed += 1;
      } else {
        bucket.openUnused += 1;
      }

      if (currentUsed) {
        if (previous.cause === "user") {
          firstUseAfterUser += 1;
        } else {
          firstUseAfterAutomatic += 1;
        }
        if (current.cause === "user") {
          firstUseCurrentUser += 1;
        } else {
          firstUseCurrentAutomatic += 1;
        }
      }
    }

    previousByItem.set(key, current);
  }

  const transitions = Object.freeze(
    [...bucketMap.values()]
      .sort(
        (a, b) =>
          causeOrder[a.previousCause] - causeOrder[b.previousCause] ||
          causeOrder[a.currentCause] - causeOrder[b.currentCause] ||
          Number(b.previousUsed) - Number(a.previousUsed) ||
          Number(b.currentUsed) - Number(a.currentUsed),
      )
      .map((bucket) => Object.freeze({ ...bucket })),
  );

  const totalLifetimes = history.lifetimes.length;
  const usedTotal = completedUsed + openUsed;

  const totals: ReloadUseOriginTotals = Object.freeze({
    totalLifetimes,
    initialLifetimes,
    transitionCount,
    firstUseAfterUser,
    firstUseAfterAutomatic,
    firstUseInInitial,
    completedUsed,
    completedUnused,
    openUsed,
    openUnused,
    usedTotal,
  });

  const matrixTotals = matrix.totals;
  const matrixReconciliation: ReloadUseMatrixReconciliation = Object.freeze({
    totalLoads: matrixTotals.totalLoads,
    usedTotal: matrixTotals.usedTotal,
    unloadedUsed: matrixTotals.unloadedUsed,
    openUsed: matrixTotals.openUsed,
    unloadedUnused: matrixTotals.unloadedUnused,
    openUnused: matrixTotals.openUnused,
    matches:
      totalLifetimes === matrixTotals.totalLoads &&
      usedTotal === matrixTotals.usedTotal &&
      completedUsed === matrixTotals.unloadedUsed &&
      openUsed === matrixTotals.openUsed &&
      completedUnused === matrixTotals.unloadedUnused &&
      openUnused === matrixTotals.openUnused,
  });

  return Object.freeze({
    completedRounds: history.completedRounds,
    currentRound: history.currentRound,
    unfinishedRound: history.unfinishedRound,
    transitions,
    firstUseByPreviousCause: Object.freeze({
      user: firstUseAfterUser,
      automatic: firstUseAfterAutomatic,
    }),
    firstUseByCurrentCause: Object.freeze({
      user: firstUseCurrentUser,
      automatic: firstUseCurrentAutomatic,
    }),
    totals,
    matrixReconciliation,
  });
}

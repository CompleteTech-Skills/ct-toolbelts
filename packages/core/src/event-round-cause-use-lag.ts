import { summarizeReloadUseOrigin } from "./event-reload-use-origin.ts";
import {
  summarizeRoundFirstUseLatency,
  type RoundFirstUseState,
} from "./round-first-use-latency.ts";
import type { ItemRef, LoadCause, SessionEvent } from "./session-events.ts";

export type CauseUseLagOccurrence = {
  readonly occurrence: number;
  readonly item: ItemRef;
  readonly cause: LoadCause;
  readonly isReload: boolean;
  readonly loadedRound: number;
  readonly firstUseRound: number | null;
  readonly completedRoundsToFirstUse: number | null;
  readonly state: RoundFirstUseState;
};

export type CauseUseLagGroup = {
  readonly item: ItemRef;
  readonly occurrences: readonly CauseUseLagOccurrence[];
};

export type CauseUseLagTotals = {
  readonly totalLoads: number;
  readonly initialLoads: number;
  readonly reloadLoads: number;
  readonly usedTotal: number;
  readonly usedInitial: number;
  readonly usedReloads: number;
  readonly unloadedUnused: number;
  readonly pending: number;
  readonly totalCompletedRoundsToFirstUse: number;
};

export type ReloadOriginCauseComparison = {
  readonly latencyUsedTotal: number;
  readonly originUsedTotal: number;
  readonly latencyUsedInitial: number;
  readonly originUsedInitial: number;
  readonly latencyUsedReloadsByCause: Readonly<Record<LoadCause, number>>;
  readonly originUsedReloadsByCause: Readonly<Record<LoadCause, number>>;
  readonly latencyTotalLoads: number;
  readonly originTotalLifetimes: number;
  readonly latencyUnloadedUnused: number;
  readonly originUnloadedUnused: number;
  readonly latencyPending: number;
  readonly originPending: number;
  readonly matrixMatches: boolean;
  readonly matches: boolean;
};

export type EventRoundCauseUseLagReport = {
  readonly completedRounds: number;
  readonly currentRound: number;
  readonly unfinishedRound: boolean;
  readonly occurrences: readonly CauseUseLagOccurrence[];
  readonly groups: readonly CauseUseLagGroup[];
  readonly byCause: Readonly<Record<LoadCause, CauseUseLagTotals>>;
  readonly originComparison: ReloadOriginCauseComparison;
};

type MutableCauseTotals = {
  totalLoads: number;
  initialLoads: number;
  reloadLoads: number;
  usedTotal: number;
  usedInitial: number;
  usedReloads: number;
  unloadedUnused: number;
  pending: number;
  totalCompletedRoundsToFirstUse: number;
};

function itemKey(item: ItemRef): string {
  return `${item.kind}\0${item.id}`;
}

function emptyCauseTotals(): MutableCauseTotals {
  return {
    totalLoads: 0,
    initialLoads: 0,
    reloadLoads: 0,
    usedTotal: 0,
    usedInitial: 0,
    usedReloads: 0,
    unloadedUnused: 0,
    pending: 0,
    totalCompletedRoundsToFirstUse: 0,
  };
}

/**
 * Group per-load first-use latency records by load occurrence, item kind, and
 * item ID, then compare cause totals with `summarizeReloadUseOrigin`.
 *
 * Unused removals and still-open lifetimes carry `null` latency and add zero
 * to `totalCompletedRoundsToFirstUse`. Only validated event metadata is read.
 */
export function summarizeEventRoundCauseUseLag(
  events: readonly SessionEvent[],
): EventRoundCauseUseLagReport {
  const origin = summarizeReloadUseOrigin(events);
  const latency = summarizeRoundFirstUseLatency(events);

  const grouped = new Map<
    string,
    { item: ItemRef; occurrences: CauseUseLagOccurrence[] }
  >();
  const occurrences: CauseUseLagOccurrence[] = [];
  const byCause: Record<LoadCause, MutableCauseTotals> = {
    user: emptyCauseTotals(),
    automatic: emptyCauseTotals(),
  };

  for (const record of latency) {
    const key = itemKey(record.item);
    let group = grouped.get(key);
    if (!group) {
      group = {
        item: Object.freeze({ kind: record.item.kind, id: record.item.id }),
        occurrences: [],
      };
      grouped.set(key, group);
    }

    const occurrenceNumber = group.occurrences.length + 1;
    const isReload = occurrenceNumber > 1;
    const hasLatency =
      record.state === "used" && record.completedRoundsToFirstUse !== null;

    if (
      (record.state === "used") !==
        (record.completedRoundsToFirstUse !== null) ||
      (record.completedRoundsToFirstUse !== null &&
        record.completedRoundsToFirstUse < 0)
    ) {
      throw new TypeError("Inconsistent first-use latency state");
    }

    const entry: CauseUseLagOccurrence = Object.freeze({
      occurrence: occurrenceNumber,
      item: group.item,
      cause: record.cause,
      isReload,
      loadedRound: record.loadedRound,
      firstUseRound: record.firstUseRound,
      completedRoundsToFirstUse: record.completedRoundsToFirstUse,
      state: record.state,
    });

    group.occurrences.push(entry);
    occurrences.push(entry);

    const totals = byCause[record.cause];
    totals.totalLoads += 1;
    if (isReload) {
      totals.reloadLoads += 1;
    } else {
      totals.initialLoads += 1;
    }

    if (hasLatency) {
      totals.usedTotal += 1;
      totals.totalCompletedRoundsToFirstUse +=
        record.completedRoundsToFirstUse!;
      if (isReload) {
        totals.usedReloads += 1;
      } else {
        totals.usedInitial += 1;
      }
    } else if (record.state === "unloaded-unused") {
      totals.unloadedUnused += 1;
    } else {
      totals.pending += 1;
    }
  }

  const groups: CauseUseLagGroup[] = [...grouped.values()].map((group) =>
    Object.freeze({
      item: group.item,
      occurrences: Object.freeze(group.occurrences),
    }),
  );

  const latencyTotalLoads =
    byCause.user.totalLoads + byCause.automatic.totalLoads;
  const latencyUsedTotal = byCause.user.usedTotal + byCause.automatic.usedTotal;
  const latencyUsedInitial =
    byCause.user.usedInitial + byCause.automatic.usedInitial;
  const latencyUnloadedUnused =
    byCause.user.unloadedUnused + byCause.automatic.unloadedUnused;
  const latencyPending = byCause.user.pending + byCause.automatic.pending;
  const latencyUsedReloadsByCause: Readonly<Record<LoadCause, number>> =
    Object.freeze({
      user: byCause.user.usedReloads,
      automatic: byCause.automatic.usedReloads,
    });
  const originUsedReloadsByCause: Readonly<Record<LoadCause, number>> =
    Object.freeze({
      user: origin.firstUseByCurrentCause.user,
      automatic: origin.firstUseByCurrentCause.automatic,
    });

  const matches =
    latencyTotalLoads === origin.totals.totalLifetimes &&
    latencyUsedTotal === origin.totals.usedTotal &&
    latencyUsedInitial === origin.totals.firstUseInInitial &&
    latencyUsedReloadsByCause.user === originUsedReloadsByCause.user &&
    latencyUsedReloadsByCause.automatic ===
      originUsedReloadsByCause.automatic &&
    latencyUnloadedUnused === origin.totals.completedUnused &&
    latencyPending === origin.totals.openUnused &&
    origin.matrixReconciliation.matches;

  const originComparison: ReloadOriginCauseComparison = Object.freeze({
    latencyUsedTotal,
    originUsedTotal: origin.totals.usedTotal,
    latencyUsedInitial,
    originUsedInitial: origin.totals.firstUseInInitial,
    latencyUsedReloadsByCause,
    originUsedReloadsByCause,
    latencyTotalLoads,
    originTotalLifetimes: origin.totals.totalLifetimes,
    latencyUnloadedUnused,
    originUnloadedUnused: origin.totals.completedUnused,
    latencyPending,
    originPending: origin.totals.openUnused,
    matrixMatches: origin.matrixReconciliation.matches,
    matches,
  });

  return Object.freeze({
    completedRounds: origin.completedRounds,
    currentRound: origin.currentRound,
    unfinishedRound: origin.unfinishedRound,
    occurrences: Object.freeze(occurrences),
    groups: Object.freeze(groups),
    byCause: Object.freeze({
      user: Object.freeze(byCause.user),
      automatic: Object.freeze(byCause.automatic),
    }),
    originComparison,
  });
}

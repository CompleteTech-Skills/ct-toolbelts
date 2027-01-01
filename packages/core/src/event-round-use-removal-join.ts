import {
  summarizeRoundItemTurnover,
  type RoundItemTurnover,
  type RoundItemTurnoverEntry,
} from "./event-round-item-turnover.ts";
import {
  summarizeUseBeforeRemoval,
  type IndividualItemRef,
  type LoadIntervalUseRecord,
} from "./event-use-before-removal.ts";
import type { ItemRef, LoadCause, SessionEvent } from "./session-events.ts";

export type RoundItemRemovalUseRecord = {
  readonly item: IndividualItemRef;
  readonly qualifiedId: string;
  readonly lifetime: number;
  readonly cause: LoadCause;
  readonly loadedRound: number;
  readonly loadedTime: string;
  readonly removedRound: number;
  readonly removedTime: string;
  readonly loadedAndRemovedInSameRound: boolean;
  readonly carriedFromPreviousRound: boolean;
  readonly repeatedLoadCount: number;
  readonly usedInInterval: boolean;
  readonly firstUseInIntervalRound: number | null;
  readonly firstUseInIntervalTime: string | null;
  readonly useCountInInterval: number;
  readonly priorLifetimeUseRound: number | null;
  readonly priorLifetimeUseOnly: boolean;
  readonly usedInSession: boolean;
};

export type RoundBeltRemovalRecord = {
  readonly item: ItemRef & { readonly kind: "belt" };
  readonly lifetime: number;
  readonly cause: LoadCause;
  readonly loadedRound: number;
  readonly removedRound: number;
  readonly loadedAndRemovedInSameRound: boolean;
  readonly carriedFromPreviousRound: boolean;
  readonly repeatedLoadCount: number;
  readonly usedInSession: boolean;
};

export type RoundUseRemovalCounts = {
  readonly removedItems: number;
  readonly usedInInterval: number;
  readonly unusedInInterval: number;
  readonly priorLifetimeUseOnly: number;
  readonly neverUsedInSession: number;
  readonly userLoaded: number;
  readonly automaticLoaded: number;
  readonly removedBelts: number;
};

export type RoundUseRemovalSlice = {
  readonly round: number;
  readonly completed: boolean;
  readonly removals: readonly RoundItemRemovalUseRecord[];
  readonly usedInInterval: readonly RoundItemRemovalUseRecord[];
  readonly unusedInInterval: readonly RoundItemRemovalUseRecord[];
  readonly priorLifetimeUseOnly: readonly RoundItemRemovalUseRecord[];
  readonly beltRemovals: readonly RoundBeltRemovalRecord[];
  readonly counts: RoundUseRemovalCounts;
};

export type RoundUseRemovalJoinReport = {
  readonly completedRounds: number;
  readonly currentRound: number;
  readonly rounds: readonly RoundUseRemovalSlice[];
  readonly unfinished: RoundUseRemovalSlice | null;
  readonly totals: RoundUseRemovalCounts;
};

function itemKey(item: ItemRef): string {
  return `${item.kind}\0${item.id}`;
}

function emptyCounts(): {
  removedItems: number;
  usedInInterval: number;
  unusedInInterval: number;
  priorLifetimeUseOnly: number;
  neverUsedInSession: number;
  userLoaded: number;
  automaticLoaded: number;
  removedBelts: number;
} {
  return {
    removedItems: 0,
    usedInInterval: 0,
    unusedInInterval: 0,
    priorLifetimeUseOnly: 0,
    neverUsedInSession: 0,
    userLoaded: 0,
    automaticLoaded: 0,
    removedBelts: 0,
  };
}

function addCounts(
  target: ReturnType<typeof emptyCounts>,
  source: RoundUseRemovalCounts,
): void {
  target.removedItems += source.removedItems;
  target.usedInInterval += source.usedInInterval;
  target.unusedInInterval += source.unusedInInterval;
  target.priorLifetimeUseOnly += source.priorLifetimeUseOnly;
  target.neverUsedInSession += source.neverUsedInSession;
  target.userLoaded += source.userLoaded;
  target.automaticLoaded += source.automaticLoaded;
  target.removedBelts += source.removedBelts;
}

function indexIntervalsByItem(
  intervals: readonly LoadIntervalUseRecord[],
): Map<string, LoadIntervalUseRecord[]> {
  const byItem = new Map<string, LoadIntervalUseRecord[]>();
  for (const interval of intervals) {
    const key = itemKey(interval.item);
    let list = byItem.get(key);
    if (!list) {
      list = [];
      byItem.set(key, list);
    }
    list.push(interval);
  }
  return byItem;
}

function joinRoundSlice(
  roundTurnover: RoundItemTurnover,
  intervalsByItem: Map<string, LoadIntervalUseRecord[]>,
  usedItemsInSession: ReadonlySet<string>,
): RoundUseRemovalSlice {
  const removals: RoundItemRemovalUseRecord[] = [];
  const usedInInterval: RoundItemRemovalUseRecord[] = [];
  const unusedInInterval: RoundItemRemovalUseRecord[] = [];
  const priorLifetimeUseOnly: RoundItemRemovalUseRecord[] = [];
  const beltRemovals: RoundBeltRemovalRecord[] = [];
  const counts = emptyCounts();

  for (const entry of roundTurnover.departed) {
    if (entry.item.kind === "belt") {
      beltRemovals.push(buildBeltRemoval(entry, usedItemsInSession));
      counts.removedBelts += 1;
      continue;
    }

    const key = itemKey(entry.item);
    const intervalList = intervalsByItem.get(key);
    const interval = intervalList?.[entry.lifetime - 1];
    if (
      !interval ||
      interval.cause !== entry.cause ||
      interval.loadedRound !== entry.loadedRound ||
      interval.removedRound !== entry.unloadedRound ||
      interval.removedRound === null ||
      interval.removedTime === null
    ) {
      throw new TypeError("Inconsistent session event projections");
    }

    const wasUsedInInterval = interval.firstUsedRound !== null;
    const onlyPriorLifetimeUse =
      !wasUsedInInterval && interval.priorUseRound !== null;

    const record: RoundItemRemovalUseRecord = Object.freeze({
      item: interval.item,
      qualifiedId: interval.qualifiedId,
      lifetime: entry.lifetime,
      cause: entry.cause,
      loadedRound: entry.loadedRound,
      loadedTime: interval.loadedTime,
      removedRound: interval.removedRound,
      removedTime: interval.removedTime,
      loadedAndRemovedInSameRound: entry.loadedAndRemovedInSameRound,
      carriedFromPreviousRound: entry.carriedFromPreviousRound,
      repeatedLoadCount: entry.repeatedLoadCount,
      usedInInterval: wasUsedInInterval,
      firstUseInIntervalRound: interval.firstUsedRound,
      firstUseInIntervalTime: interval.firstUsedTime,
      useCountInInterval: interval.useCount,
      priorLifetimeUseRound: interval.priorUseRound,
      priorLifetimeUseOnly: onlyPriorLifetimeUse,
      usedInSession: usedItemsInSession.has(key),
    });

    removals.push(record);
    counts.removedItems += 1;
    if (entry.cause === "user") counts.userLoaded += 1;
    else counts.automaticLoaded += 1;

    if (wasUsedInInterval) {
      usedInInterval.push(record);
      counts.usedInInterval += 1;
    } else {
      unusedInInterval.push(record);
      counts.unusedInInterval += 1;
      if (onlyPriorLifetimeUse) {
        priorLifetimeUseOnly.push(record);
        counts.priorLifetimeUseOnly += 1;
      } else if (!record.usedInSession) {
        counts.neverUsedInSession += 1;
      }
    }
  }

  return Object.freeze({
    round: roundTurnover.round,
    completed: roundTurnover.completed,
    removals: Object.freeze(removals),
    usedInInterval: Object.freeze(usedInInterval),
    unusedInInterval: Object.freeze(unusedInInterval),
    priorLifetimeUseOnly: Object.freeze(priorLifetimeUseOnly),
    beltRemovals: Object.freeze(beltRemovals),
    counts: Object.freeze(counts),
  });
}

function buildBeltRemoval(
  entry: RoundItemTurnoverEntry,
  usedItemsInSession: ReadonlySet<string>,
): RoundBeltRemovalRecord {
  if (entry.unloadedRound === null) {
    throw new TypeError("Inconsistent session event projections");
  }
  return Object.freeze({
    item: Object.freeze({ kind: "belt", id: entry.item.id }),
    lifetime: entry.lifetime,
    cause: entry.cause,
    loadedRound: entry.loadedRound,
    removedRound: entry.unloadedRound,
    loadedAndRemovedInSameRound: entry.loadedAndRemovedInSameRound,
    carriedFromPreviousRound: entry.carriedFromPreviousRound,
    repeatedLoadCount: entry.repeatedLoadCount,
    usedInSession: usedItemsInSession.has(itemKey(entry.item)),
  });
}

/**
 * Join `summarizeRoundItemTurnover` and `summarizeUseBeforeRemoval` over one
 * supplied session history to report, for each removal round, whether each
 * removed individual item (skill or tool) was used during that specific load
 * interval or only in an earlier lifetime.
 *
 * Matching pairs each departed turnover entry with its interval by
 * `(kind, id)` and 1-based lifetime sequence, keeping repeated unload/reload
 * cycles within the same round and identical timestamps unambiguous. Belt
 * removals are returned separately and excluded from individual item totals.
 * Completed rounds and any unfinished final round remain separate.
 *
 * Adds no event fields, stores no conversation data, and performs no logging.
 */
export function joinRoundUseAndRemoval(
  events: readonly SessionEvent[],
): RoundUseRemovalJoinReport {
  const turnover = summarizeRoundItemTurnover(events);
  const useBeforeRemoval = summarizeUseBeforeRemoval(events);
  const intervalsByItem = indexIntervalsByItem(useBeforeRemoval.intervals);
  const usedItemsInSession = new Set(
    events
      .filter((event) => event.type === "use")
      .map((event) => itemKey(event.item)),
  );

  const totals = emptyCounts();
  const rounds = Object.freeze(
    turnover.rounds.map((roundTurnover) => {
      const slice = joinRoundSlice(
        roundTurnover,
        intervalsByItem,
        usedItemsInSession,
      );
      addCounts(totals, slice.counts);
      return slice;
    }),
  );

  const unfinished =
    turnover.unfinished !== null
      ? joinRoundSlice(turnover.unfinished, intervalsByItem, usedItemsInSession)
      : null;
  if (unfinished !== null) {
    addCounts(totals, unfinished.counts);
  }

  return Object.freeze({
    completedRounds: turnover.completedRounds,
    currentRound: turnover.currentRound,
    rounds,
    unfinished,
    totals: Object.freeze(totals),
  });
}

import { summarizeUnusedLoadHistory } from "./event-unused-load-history.ts";
import type { LoadCause, SessionEvent } from "./session-events.ts";

export type LoadUseRoundMatrixRow = {
  readonly loadRound: number;
  readonly cause: LoadCause;
  readonly totalLoads: number;
  readonly firstUseByRound: Readonly<Record<string, number>>;
  readonly usedTotal: number;
  readonly unloadedUsed: number;
  readonly openUsed: number;
  readonly unloadedUnused: number;
  readonly openUnused: number;
};

export type LoadUseRoundMatrixTotals = {
  readonly totalLoads: number;
  readonly usedTotal: number;
  readonly unloadedUsed: number;
  readonly openUsed: number;
  readonly unloadedUnused: number;
  readonly openUnused: number;
  readonly firstUseByRound: Readonly<Record<string, number>>;
};

export type LoadUseRoundStatus = {
  readonly completed: readonly number[];
  readonly unfinished: number | null;
};

export type LoadUseRoundMatrix = {
  readonly completedRounds: number;
  readonly currentRound: number;
  readonly unfinishedRound: boolean;
  readonly roundStatus: LoadUseRoundStatus;
  readonly useRounds: readonly number[];
  readonly rows: readonly LoadUseRoundMatrixRow[];
  readonly totals: LoadUseRoundMatrixTotals;
};

type MutableRow = {
  loadRound: number;
  cause: LoadCause;
  totalLoads: number;
  firstUseByRound: Map<number, number>;
  usedTotal: number;
  unloadedUsed: number;
  openUsed: number;
  unloadedUnused: number;
  openUnused: number;
};

function freezeFirstUseRecord(
  counts: Map<number, number>,
  useRounds: readonly number[],
): Readonly<Record<string, number>> {
  const record: Record<string, number> = {};
  for (const round of useRounds) {
    record[String(round)] = counts.get(round) ?? 0;
  }
  return Object.freeze(record);
}

/**
 * Derive a read-only aggregate matrix from recorded session events.
 *
 * Rows are keyed by (loadRound, cause). Columns record first-use counts by
 * round while keeping unloaded unused lifetimes separate from still-open
 * unused lifetimes, and completed rounds separate from any unfinished round.
 *
 * Output contains aggregate counts only: no item IDs, item kinds, timestamps,
 * or conversation text.
 */
export function buildLoadUseRoundMatrix(
  events: readonly SessionEvent[],
): LoadUseRoundMatrix {
  const summary = summarizeUnusedLoadHistory(events);
  const lastRound = summary.unfinishedRound
    ? summary.currentRound
    : summary.completedRounds;

  const completed: number[] = [];
  for (let round = 1; round <= summary.completedRounds; round++) {
    completed.push(round);
  }
  const useRounds: number[] = [];
  for (let round = 1; round <= lastRound; round++) {
    useRounds.push(round);
  }

  const rowMap = new Map<string, MutableRow>();
  const totalFirstUseByRound = new Map<number, number>();
  let totalLoads = 0;
  let usedTotal = 0;
  let unloadedUsed = 0;
  let openUsed = 0;
  let unloadedUnused = 0;
  let openUnused = 0;

  for (const lifetime of summary.lifetimes) {
    const rowKey = `${lifetime.loadedRound}\0${lifetime.cause}`;
    let row = rowMap.get(rowKey);
    if (!row) {
      row = {
        loadRound: lifetime.loadedRound,
        cause: lifetime.cause,
        totalLoads: 0,
        firstUseByRound: new Map<number, number>(),
        usedTotal: 0,
        unloadedUsed: 0,
        openUsed: 0,
        unloadedUnused: 0,
        openUnused: 0,
      };
      rowMap.set(rowKey, row);
    }

    row.totalLoads += 1;
    totalLoads += 1;

    if (lifetime.usedRound !== null) {
      row.usedTotal += 1;
      usedTotal += 1;
      row.firstUseByRound.set(
        lifetime.usedRound,
        (row.firstUseByRound.get(lifetime.usedRound) ?? 0) + 1,
      );
      totalFirstUseByRound.set(
        lifetime.usedRound,
        (totalFirstUseByRound.get(lifetime.usedRound) ?? 0) + 1,
      );
    }

    if (lifetime.outcome === "used") {
      row.unloadedUsed += 1;
      unloadedUsed += 1;
    } else if (lifetime.outcome === "open-used") {
      row.openUsed += 1;
      openUsed += 1;
    } else if (lifetime.outcome === "unloaded-unused") {
      row.unloadedUnused += 1;
      unloadedUnused += 1;
    } else {
      row.openUnused += 1;
      openUnused += 1;
    }
  }

  const causeOrder: Record<LoadCause, number> = {
    user: 0,
    automatic: 1,
  };
  const sortedRows = [...rowMap.values()].sort(
    (a, b) =>
      a.loadRound - b.loadRound || causeOrder[a.cause] - causeOrder[b.cause],
  );

  const rows: LoadUseRoundMatrixRow[] = sortedRows.map((row) =>
    Object.freeze({
      loadRound: row.loadRound,
      cause: row.cause,
      totalLoads: row.totalLoads,
      firstUseByRound: freezeFirstUseRecord(row.firstUseByRound, useRounds),
      usedTotal: row.usedTotal,
      unloadedUsed: row.unloadedUsed,
      openUsed: row.openUsed,
      unloadedUnused: row.unloadedUnused,
      openUnused: row.openUnused,
    }),
  );

  const frozenTotals: LoadUseRoundMatrixTotals = Object.freeze({
    totalLoads,
    usedTotal,
    unloadedUsed,
    openUsed,
    unloadedUnused,
    openUnused,
    firstUseByRound: freezeFirstUseRecord(totalFirstUseByRound, useRounds),
  });

  const roundStatus: LoadUseRoundStatus = Object.freeze({
    completed: Object.freeze(completed),
    unfinished: summary.unfinishedRound ? summary.currentRound : null,
  });

  return Object.freeze({
    completedRounds: summary.completedRounds,
    currentRound: summary.currentRound,
    unfinishedRound: summary.unfinishedRound,
    roundStatus,
    useRounds: Object.freeze(useRounds),
    rows: Object.freeze(rows),
    totals: frozenTotals,
  });
}

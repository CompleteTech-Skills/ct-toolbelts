import {
  summarizeUseBeforeRemoval,
  type IndividualItemRef,
  type LoadIntervalUseRecord,
} from "./event-use-before-removal.ts";
import type { LoadCause, SessionEvent } from "./session-events.ts";

export type AbsenceGapStatus = "returned" | "still-absent";

export type AbsenceGapRecord = {
  readonly item: IndividualItemRef;
  readonly qualifiedId: string;
  readonly removedRound: number;
  readonly removedTime: string;
  readonly removedInUnfinishedRound: boolean;
  readonly usedBeforeRemoval: boolean;
  readonly priorFirstUsedRound: number | null;
  readonly priorUseRound: number | null;
  readonly priorCause: LoadCause;
  readonly priorRepeatedLoads: number;
  readonly status: AbsenceGapStatus;
  readonly returnedRound: number | null;
  readonly returnedTime: string | null;
  readonly returnCause: LoadCause | null;
  readonly sameRoundReturn: boolean;
  readonly absentRounds: readonly number[];
  readonly absentRoundCount: number;
  readonly firstAbsentRound: number | null;
  readonly lastAbsentRound: number | null;
};

export type AbsenceReturnTotals = {
  readonly total: number;
  readonly user: number;
  readonly automatic: number;
  readonly sameRound: number;
  readonly withAbsentRounds: number;
};

export type AbsenceByUseTotals = {
  readonly returnedUser: number;
  readonly returnedAutomatic: number;
  readonly stillAbsent: number;
};

export type AbsenceBetweenLoadsTotals = {
  readonly gaps: number;
  readonly returned: number;
  readonly stillAbsent: number;
  readonly usedBeforeRemoval: number;
  readonly unusedBeforeRemoval: number;
  readonly removedInUnfinishedRound: number;
  readonly excludedBeltIntervals: number;
  readonly completedAbsentRounds: number;
  readonly byReturn: AbsenceReturnTotals;
  readonly byPriorUse: {
    readonly used: AbsenceByUseTotals;
    readonly unused: AbsenceByUseTotals;
  };
};

export type AbsenceBetweenLoadsReport = {
  readonly completedRounds: number;
  readonly currentRound: number;
  readonly gaps: readonly AbsenceGapRecord[];
  readonly returned: readonly AbsenceGapRecord[];
  readonly stillAbsent: readonly AbsenceGapRecord[];
  readonly totals: AbsenceBetweenLoadsTotals;
};

type MutableByUseTotals = {
  returnedUser: number;
  returnedAutomatic: number;
  stillAbsent: number;
};

/**
 * Reconstruct absence gaps between an individual item's removal and its next
 * load using `summarizeUseBeforeRemoval`.
 *
 * Each gap records which completed rounds were spent entirely absent, whether
 * the item had recorded use before removal (including prior session use), and
 * whether it returned automatically or through a fresh user action. Items that
 * remain unloaded stay open through the last completed round. Repeated loads
 * within an active lifetime are already collapsed by `summarizeUseBeforeRemoval`
 * and are not treated as returns. Belt intervals are validated upstream and
 * excluded from individual item gaps. Tool and skill IDs with the same spelling
 * are tracked independently via `qualifiedId`.
 */
export function summarizeAbsenceBetweenLoads(
  events: readonly SessionEvent[],
): AbsenceBetweenLoadsReport {
  const report = summarizeUseBeforeRemoval(events);
  const { completedRounds, currentRound } = report;

  const intervalsByItem = new Map<string, LoadIntervalUseRecord[]>();
  for (const interval of report.intervals) {
    let list = intervalsByItem.get(interval.qualifiedId);
    if (!list) {
      list = [];
      intervalsByItem.set(interval.qualifiedId, list);
    }
    list.push(interval);
  }

  const sortable: Array<{ record: AbsenceGapRecord; order: number }> = [];
  let orderCounter = 0;

  for (const list of intervalsByItem.values()) {
    for (let index = 0; index < list.length; index += 1) {
      const interval = list[index];
      if (interval.removedRound === null || interval.removedTime === null) {
        continue;
      }

      const next = index + 1 < list.length ? list[index + 1] : null;
      const usedBeforeRemoval =
        interval.firstUsedRound !== null || interval.priorUseRound !== null;
      const removedInUnfinishedRound = interval.removedRound > completedRounds;

      const startRound = interval.removedRound + 1;
      const endRound = next
        ? Math.min(next.loadedRound - 1, completedRounds)
        : completedRounds;
      const absentRounds: number[] = [];
      for (let round = startRound; round <= endRound; round += 1) {
        absentRounds.push(round);
      }

      const status: AbsenceGapStatus = next ? "returned" : "still-absent";
      const sameRoundReturn =
        next !== null && next.loadedRound === interval.removedRound;

      const record: AbsenceGapRecord = Object.freeze({
        item: Object.freeze({
          kind: interval.item.kind,
          id: interval.item.id,
        }),
        qualifiedId: interval.qualifiedId,
        removedRound: interval.removedRound,
        removedTime: interval.removedTime,
        removedInUnfinishedRound,
        usedBeforeRemoval,
        priorFirstUsedRound: interval.firstUsedRound,
        priorUseRound: interval.priorUseRound,
        priorCause: interval.cause,
        priorRepeatedLoads: interval.repeatedLoads,
        status,
        returnedRound: next ? next.loadedRound : null,
        returnedTime: next ? next.loadedTime : null,
        returnCause: next ? next.cause : null,
        sameRoundReturn,
        absentRounds: Object.freeze(absentRounds),
        absentRoundCount: absentRounds.length,
        firstAbsentRound: absentRounds.length > 0 ? absentRounds[0] : null,
        lastAbsentRound:
          absentRounds.length > 0
            ? absentRounds[absentRounds.length - 1]
            : null,
      });

      sortable.push({ record, order: orderCounter });
      orderCounter += 1;
    }
  }

  sortable.sort(
    (a, b) =>
      a.record.removedRound - b.record.removedRound ||
      (a.record.removedTime < b.record.removedTime
        ? -1
        : a.record.removedTime > b.record.removedTime
          ? 1
          : 0) ||
      (a.record.qualifiedId < b.record.qualifiedId
        ? -1
        : a.record.qualifiedId > b.record.qualifiedId
          ? 1
          : 0) ||
      a.order - b.order,
  );

  const gaps: AbsenceGapRecord[] = [];
  const returned: AbsenceGapRecord[] = [];
  const stillAbsent: AbsenceGapRecord[] = [];

  let usedBeforeRemovalCount = 0;
  let unusedBeforeRemovalCount = 0;
  let removedInUnfinishedRoundCount = 0;
  let completedAbsentRounds = 0;
  let returnUser = 0;
  let returnAutomatic = 0;
  let sameRoundReturns = 0;
  let returnsWithAbsentRounds = 0;

  const byUseUsed: MutableByUseTotals = {
    returnedUser: 0,
    returnedAutomatic: 0,
    stillAbsent: 0,
  };
  const byUseUnused: MutableByUseTotals = {
    returnedUser: 0,
    returnedAutomatic: 0,
    stillAbsent: 0,
  };

  for (const { record } of sortable) {
    gaps.push(record);
    completedAbsentRounds += record.absentRoundCount;

    if (record.usedBeforeRemoval) {
      usedBeforeRemovalCount += 1;
    } else {
      unusedBeforeRemovalCount += 1;
    }
    if (record.removedInUnfinishedRound) {
      removedInUnfinishedRoundCount += 1;
    }

    const bucket = record.usedBeforeRemoval ? byUseUsed : byUseUnused;
    if (record.status === "returned") {
      returned.push(record);
      if (record.returnCause === "user") {
        returnUser += 1;
        bucket.returnedUser += 1;
      } else {
        returnAutomatic += 1;
        bucket.returnedAutomatic += 1;
      }
      if (record.sameRoundReturn) {
        sameRoundReturns += 1;
      }
      if (record.absentRoundCount > 0) {
        returnsWithAbsentRounds += 1;
      }
    } else {
      stillAbsent.push(record);
      bucket.stillAbsent += 1;
    }
  }

  return Object.freeze({
    completedRounds,
    currentRound,
    gaps: Object.freeze(gaps),
    returned: Object.freeze(returned),
    stillAbsent: Object.freeze(stillAbsent),
    totals: Object.freeze({
      gaps: gaps.length,
      returned: returned.length,
      stillAbsent: stillAbsent.length,
      usedBeforeRemoval: usedBeforeRemovalCount,
      unusedBeforeRemoval: unusedBeforeRemovalCount,
      removedInUnfinishedRound: removedInUnfinishedRoundCount,
      excludedBeltIntervals: report.totals.excludedBeltIntervals,
      completedAbsentRounds,
      byReturn: Object.freeze({
        total: returned.length,
        user: returnUser,
        automatic: returnAutomatic,
        sameRound: sameRoundReturns,
        withAbsentRounds: returnsWithAbsentRounds,
      }),
      byPriorUse: Object.freeze({
        used: Object.freeze(byUseUsed),
        unused: Object.freeze(byUseUnused),
      }),
    }),
  });
}

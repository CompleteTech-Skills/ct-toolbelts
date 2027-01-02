import { createEventLogRoundSeek } from "./event-log-round-seek.ts";
import { readEvent } from "./event-unused-load-history.ts";
import type { ItemRef, LoadCause, SessionEvent } from "./session-events.ts";
import type {
  ReloadUseOriginSummary,
  ReloadUseTransitionBucket,
} from "./event-reload-use-origin.ts";
import type { RoundSeekResult } from "./event-log-round-seek.ts";

export type PrecedingLoad = {
  readonly cause: LoadCause;
  readonly round: number;
};

export type RoundLoadOrigin = {
  readonly item: ItemRef;
  readonly cause: LoadCause;
  readonly precedingLoad: PrecedingLoad | null;
};

export type RoundUseOrigin = {
  readonly item: ItemRef;
  readonly cause: LoadCause;
  readonly loadedRound: number;
  readonly precedingLoad: PrecedingLoad | null;
};

export type RoundReloadOriginResult =
  | { readonly status: "missing" }
  | {
      readonly status: "unfinished" | "completed";
      readonly events: readonly SessionEvent[];
      readonly loads: readonly RoundLoadOrigin[];
      readonly uses: readonly RoundUseOrigin[];
      readonly reloadUseOrigin: ReloadUseOriginSummary;
    };

export type EventSeekReloadOrigin = {
  getRound(round: number): RoundReloadOriginResult;
  append(event: SessionEvent): void;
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

type PrecedingEntry = {
  readonly load: PrecedingLoad;
  used: boolean;
};

type ActiveLifetime = {
  readonly useOrigin: RoundUseOrigin;
  readonly previousCause: LoadCause | null;
  readonly previousUsed: boolean;
  used: boolean;
};

type RoundSummary = {
  readonly loads: readonly RoundLoadOrigin[];
  readonly uses: readonly RoundUseOrigin[];
  readonly reloadUseOrigin: ReloadUseOriginSummary;
};

const causeOrder: Readonly<Record<LoadCause, number>> = {
  user: 0,
  automatic: 1,
};

function itemKey(item: ItemRef): string {
  return `${item.kind}\0${item.id}`;
}

function transitionKey(
  previousCause: LoadCause,
  currentCause: LoadCause,
  previousUsed: boolean,
  currentUsed: boolean,
): string {
  return `${previousCause}\0${currentCause}\0${previousUsed ? 1 : 0}\0${currentUsed ? 1 : 0}`;
}

/**
 * Read one round with its reload origin, using only the session prefix through
 * that round. A load includes the immediately preceding lifetime's cause and
 * round for the same item, when one exists. Conversation content is never
 * part of session events or this projection.
 */
export function createEventSeekReloadOrigin(
  history: readonly SessionEvent[],
): EventSeekReloadOrigin {
  const seek = createEventLogRoundSeek([]);
  const active = new Map<string, ActiveLifetime>();
  const previous = new Map<string, PrecedingEntry>();
  const completedSummaries: RoundSummary[] = [];
  const buckets = new Map<string, MutableBucket>();

  let currentLoads: RoundLoadOrigin[] = [];
  let currentUses: RoundUseOrigin[] = [];
  let currentRoundHasEvents = false;
  let completedRounds = 0;
  let currentRound = 1;

  let totalLifetimes = 0;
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

  let lastCompleted: {
    readonly round: number;
    readonly result: RoundReloadOriginResult;
  } | null = null;

  function getOrCreateBucket(
    previousCause: LoadCause,
    currentCause: LoadCause,
    previousUsed: boolean,
    currentUsed: boolean,
  ): MutableBucket {
    const key = transitionKey(
      previousCause,
      currentCause,
      previousUsed,
      currentUsed,
    );
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        previousCause,
        currentCause,
        previousUsed,
        currentUsed,
        total: 0,
        completedUsed: 0,
        completedUnused: 0,
        openUsed: 0,
        openUnused: 0,
      };
      buckets.set(key, bucket);
    }
    return bucket;
  }

  function removeEmptyBucket(
    previousCause: LoadCause,
    currentCause: LoadCause,
    previousUsed: boolean,
    currentUsed: boolean,
  ): void {
    const key = transitionKey(
      previousCause,
      currentCause,
      previousUsed,
      currentUsed,
    );
    const bucket = buckets.get(key);
    if (bucket && bucket.total === 0) buckets.delete(key);
  }

  function buildReloadUseOriginSummary(): ReloadUseOriginSummary {
    const transitions: readonly ReloadUseTransitionBucket[] = Object.freeze(
      [...buckets.values()]
        .sort(
          (a, b) =>
            causeOrder[a.previousCause] - causeOrder[b.previousCause] ||
            causeOrder[a.currentCause] - causeOrder[b.currentCause] ||
            Number(b.previousUsed) - Number(a.previousUsed) ||
            Number(b.currentUsed) - Number(a.currentUsed),
        )
        .map((bucket) => Object.freeze({ ...bucket })),
    );
    const usedTotal = completedUsed + openUsed;
    return Object.freeze({
      completedRounds,
      currentRound,
      unfinishedRound: currentRoundHasEvents,
      transitions,
      firstUseByPreviousCause: Object.freeze({
        user: firstUseAfterUser,
        automatic: firstUseAfterAutomatic,
      }),
      firstUseByCurrentCause: Object.freeze({
        user: firstUseCurrentUser,
        automatic: firstUseCurrentAutomatic,
      }),
      totals: Object.freeze({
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
      }),
      matrixReconciliation: Object.freeze({
        totalLoads: totalLifetimes,
        usedTotal,
        unloadedUsed: completedUsed,
        openUsed,
        unloadedUnused: completedUnused,
        openUnused,
        matches: true,
      }),
    });
  }

  function append(raw: SessionEvent): void {
    const event = readEvent(raw);
    if (
      event.round !== currentRound ||
      (event.type === "use" && !active.has(itemKey(event.item)))
    ) {
      throw new TypeError("Invalid session event");
    }

    seek.append(event);
    currentRoundHasEvents = true;

    if (event.type === "load") {
      const key = itemKey(event.item);
      const existing = active.get(key);
      if (existing) {
        currentLoads.push(
          Object.freeze({
            item: Object.freeze({ ...event.item }),
            cause: event.cause,
            precedingLoad: null,
          }),
        );
      } else {
        const prior = previous.get(key) ?? null;
        const precedingLoad = prior ? prior.load : null;
        const frozenItem = Object.freeze({ ...event.item });
        currentLoads.push(
          Object.freeze({
            item: frozenItem,
            cause: event.cause,
            precedingLoad,
          }),
        );
        const useOrigin: RoundUseOrigin = Object.freeze({
          item: frozenItem,
          cause: event.cause,
          loadedRound: event.round,
          precedingLoad,
        });
        active.set(key, {
          useOrigin,
          previousCause: prior ? prior.load.cause : null,
          previousUsed: prior ? prior.used : false,
          used: false,
        });
        previous.set(key, {
          load: Object.freeze({ cause: event.cause, round: event.round }),
          used: false,
        });

        totalLifetimes += 1;
        openUnused += 1;
        if (!prior) {
          initialLifetimes += 1;
        } else {
          transitionCount += 1;
          const bucket = getOrCreateBucket(
            prior.load.cause,
            event.cause,
            prior.used,
            false,
          );
          bucket.total += 1;
          bucket.openUnused += 1;
        }
      }
    } else if (event.type === "use") {
      const key = itemKey(event.item);
      const current = active.get(key)!;
      currentUses.push(current.useOrigin);
      if (!current.used) {
        current.used = true;
        const prevEntry = previous.get(key);
        if (prevEntry) prevEntry.used = true;
        openUnused -= 1;
        openUsed += 1;
        if (current.previousCause === null) {
          firstUseInInitial += 1;
        } else {
          const oldBucket = getOrCreateBucket(
            current.previousCause,
            current.useOrigin.cause,
            current.previousUsed,
            false,
          );
          oldBucket.total -= 1;
          oldBucket.openUnused -= 1;
          removeEmptyBucket(
            current.previousCause,
            current.useOrigin.cause,
            current.previousUsed,
            false,
          );
          const newBucket = getOrCreateBucket(
            current.previousCause,
            current.useOrigin.cause,
            current.previousUsed,
            true,
          );
          newBucket.total += 1;
          newBucket.openUsed += 1;

          if (current.previousCause === "user") firstUseAfterUser += 1;
          else firstUseAfterAutomatic += 1;
          if (current.useOrigin.cause === "user") firstUseCurrentUser += 1;
          else firstUseCurrentAutomatic += 1;
        }
      }
    } else if (event.type === "unload") {
      const key = itemKey(event.item);
      const current = active.get(key);
      if (current) {
        active.delete(key);
        if (current.used) {
          openUsed -= 1;
          completedUsed += 1;
          if (current.previousCause !== null) {
            const bucket = getOrCreateBucket(
              current.previousCause,
              current.useOrigin.cause,
              current.previousUsed,
              true,
            );
            bucket.openUsed -= 1;
            bucket.completedUsed += 1;
          }
        } else {
          openUnused -= 1;
          completedUnused += 1;
          if (current.previousCause !== null) {
            const bucket = getOrCreateBucket(
              current.previousCause,
              current.useOrigin.cause,
              current.previousUsed,
              false,
            );
            bucket.openUnused -= 1;
            bucket.completedUnused += 1;
          }
        }
      }
    } else {
      completedRounds = event.round;
      currentRound = event.round + 1;
      currentRoundHasEvents = false;
      completedSummaries.push(
        Object.freeze({
          loads: Object.freeze(currentLoads),
          uses: Object.freeze(currentUses),
          reloadUseOrigin: buildReloadUseOriginSummary(),
        }),
      );
      currentLoads = [];
      currentUses = [];
    }
  }

  for (const event of history) append(event);

  return Object.freeze({
    getRound(round: number): RoundReloadOriginResult {
      if (lastCompleted !== null && lastCompleted.round === round) {
        return lastCompleted.result;
      }

      const result: RoundSeekResult = seek.getRound(round);
      if (result.status === "missing")
        return Object.freeze({ status: "missing" });

      if (result.status === "completed") {
        const summary = completedSummaries[round - 1]!;
        const computed = Object.freeze({
          status: "completed" as const,
          events: result.events,
          loads: summary.loads,
          uses: summary.uses,
          reloadUseOrigin: summary.reloadUseOrigin,
        });
        lastCompleted = { round, result: computed };
        return computed;
      }

      return Object.freeze({
        status: "unfinished",
        events: result.events,
        loads: Object.freeze(currentLoads.slice()),
        uses: Object.freeze(currentUses.slice()),
        reloadUseOrigin: buildReloadUseOriginSummary(),
      });
    },
    append,
  });
}

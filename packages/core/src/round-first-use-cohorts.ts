import type { ItemRef, SessionEvent } from "./session-events.ts";

export type RoundFirstUseCohort = {
  round: number;
  cause: "user" | "automatic";
  loaded: number;
  usedInLoadRound: number;
  usedLater: number;
  usedBeforeLoad: number;
  unloadedWithoutUse: number;
  awaitingUse: number;
};

type Lifetime = {
  cohort: RoundFirstUseCohort;
  usedRound: number | null;
  closed: boolean;
  usedBeforeLoad: boolean;
};

function itemKey(item: ItemRef): string {
  return `${item.kind}\0${item.id}`;
}

/** Summarize each recorded load by its first use before unload or history end. */
export function summarizeRoundFirstUseCohorts(
  events: readonly SessionEvent[],
): RoundFirstUseCohort[] {
  const cohorts = new Map<string, RoundFirstUseCohort>();
  const active = new Map<string, Lifetime>();
  const lifetimes: Lifetime[] = [];
  const usedItems = new Set<string>();

  for (const event of events) {
    if (event.type === "load") {
      const cohortKey = `${event.round}\0${event.cause}`;
      let cohort = cohorts.get(cohortKey);
      if (cohort === undefined) {
        cohort = {
          round: event.round,
          cause: event.cause,
          loaded: 0,
          usedInLoadRound: 0,
          usedLater: 0,
          usedBeforeLoad: 0,
          unloadedWithoutUse: 0,
          awaitingUse: 0,
        };
        cohorts.set(cohortKey, cohort);
      }
      cohort.loaded++;
      const key = itemKey(event.item);
      const previous = active.get(key);
      if (previous !== undefined) previous.closed = true;
      const lifetime: Lifetime = {
        cohort,
        usedRound: null,
        closed: false,
        usedBeforeLoad: usedItems.has(key),
      };
      lifetimes.push(lifetime);
      active.set(key, lifetime);
    } else if (event.type === "use") {
      const lifetime = active.get(itemKey(event.item));
      if (lifetime !== undefined && lifetime.usedRound === null) {
        lifetime.usedRound = event.round;
      }
      usedItems.add(itemKey(event.item));
    } else if (event.type === "unload") {
      const key = itemKey(event.item);
      const lifetime = active.get(key);
      if (lifetime !== undefined) {
        lifetime.closed = true;
        active.delete(key);
      }
    }
  }

  for (const lifetime of lifetimes) {
    if (lifetime.usedBeforeLoad) {
      lifetime.cohort.usedBeforeLoad++;
    } else if (lifetime.usedRound !== null) {
      if (lifetime.usedRound === lifetime.cohort.round) {
        lifetime.cohort.usedInLoadRound++;
      } else {
        lifetime.cohort.usedLater++;
      }
    } else if (lifetime.closed) {
      lifetime.cohort.unloadedWithoutUse++;
    } else {
      lifetime.cohort.awaitingUse++;
    }
  }

  return [...cohorts.values()].sort(
    (a, b) => a.round - b.round || a.cause.localeCompare(b.cause),
  );
}

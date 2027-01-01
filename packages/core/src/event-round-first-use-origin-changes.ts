import { summarizeUnusedLoadHistory } from "./event-unused-load-history.ts";
import type { ItemRef, LoadCause, SessionEvent } from "./session-events.ts";

export type RoundFirstUseOriginGroup = {
  readonly cause: LoadCause;
  readonly loadedRound: number;
  readonly items: readonly ItemRef[];
};

export type RoundFirstUseOrigin = {
  readonly round: number;
  readonly groups: readonly RoundFirstUseOriginGroup[];
};

export type FirstUseOriginMembershipChange = {
  readonly item: ItemRef;
  readonly cause: LoadCause;
  readonly loadedRound: number;
};

export type ReturningFirstUseOriginChange = {
  readonly item: ItemRef;
  readonly previousCause: LoadCause;
  readonly previousLoadedRound: number;
  readonly currentCause: LoadCause;
  readonly currentLoadedRound: number;
};

export type UnresolvedFirstUseOrigin = {
  readonly item: ItemRef;
  readonly cause: LoadCause;
  readonly loadedRound: number;
  readonly reason: "awaiting-first-use" | "unfinished-first-use";
};

export type RoundFirstUseOriginChanges = {
  readonly rounds: readonly [RoundFirstUseOrigin, RoundFirstUseOrigin];
  readonly changes: {
    readonly added: readonly FirstUseOriginMembershipChange[];
    readonly removed: readonly FirstUseOriginMembershipChange[];
    readonly returningWithChangedCause: readonly ReturningFirstUseOriginChange[];
  };
  readonly unresolved: readonly UnresolvedFirstUseOrigin[];
};

type FirstUse = {
  item: ItemRef;
  cause: LoadCause;
  loadedRound: number;
};

function itemKey(item: ItemRef): string {
  return `${item.kind}\0${item.id}`;
}

function groupFirstUses(
  firstUses: readonly FirstUse[],
  round: number,
): RoundFirstUseOrigin {
  const groups = new Map<
    string,
    { cause: LoadCause; loadedRound: number; items: ItemRef[] }
  >();
  for (const firstUse of firstUses) {
    const key = `${firstUse.cause}\0${firstUse.loadedRound}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        cause: firstUse.cause,
        loadedRound: firstUse.loadedRound,
        items: [],
      };
      groups.set(key, group);
    }
    group.items.push(firstUse.item);
  }
  return Object.freeze({
    round,
    groups: Object.freeze(
      [...groups.values()].map((group) =>
        Object.freeze({
          cause: group.cause,
          loadedRound: group.loadedRound,
          items: Object.freeze(group.items),
        }),
      ),
    ),
  });
}

/** Compare item first uses in two completed rounds and retain each load origin. */
export function summarizeRoundFirstUseOriginChanges(
  events: readonly SessionEvent[],
  previousRound: number,
  currentRound: number,
): RoundFirstUseOriginChanges {
  const history = summarizeUnusedLoadHistory(events);
  if (
    !Number.isSafeInteger(previousRound) ||
    previousRound < 1 ||
    !Number.isSafeInteger(currentRound) ||
    currentRound < 1 ||
    previousRound >= currentRound ||
    currentRound > history.completedRounds
  ) {
    throw new TypeError("Two distinct completed rounds are required");
  }

  const byRound = new Map<number, Map<string, FirstUse>>([
    [previousRound, new Map()],
    [currentRound, new Map()],
  ]);
  for (const lifetime of history.lifetimes) {
    if (
      lifetime.usedRound !== null &&
      (lifetime.usedRound === previousRound ||
        lifetime.usedRound === currentRound)
    ) {
      const uses = byRound.get(lifetime.usedRound)!;
      const key = itemKey(lifetime.item);
      if (!uses.has(key)) {
        uses.set(key, {
          item: lifetime.item,
          cause: lifetime.cause,
          loadedRound: lifetime.loadedRound,
        });
      }
    }
  }

  const previousUses = [...byRound.get(previousRound)!.values()];
  const currentUses = [...byRound.get(currentRound)!.values()];
  const previousByItem = new Map(
    previousUses.map((use) => [itemKey(use.item), use]),
  );
  const currentByItem = new Map(
    currentUses.map((use) => [itemKey(use.item), use]),
  );
  const added: FirstUseOriginMembershipChange[] = [];
  const removed: FirstUseOriginMembershipChange[] = [];
  const returningWithChangedCause: ReturningFirstUseOriginChange[] = [];

  for (const use of currentUses) {
    const previous = previousByItem.get(itemKey(use.item));
    if (!previous) {
      added.push(Object.freeze({ ...use }));
    } else if (previous.cause !== use.cause) {
      returningWithChangedCause.push(
        Object.freeze({
          item: use.item,
          previousCause: previous.cause,
          previousLoadedRound: previous.loadedRound,
          currentCause: use.cause,
          currentLoadedRound: use.loadedRound,
        }),
      );
    }
  }
  for (const use of previousUses) {
    if (!currentByItem.has(itemKey(use.item))) {
      removed.push(Object.freeze({ ...use }));
    }
  }

  const unresolved = history.lifetimes.flatMap((lifetime) => {
    const awaiting = lifetime.outcome === "open-unused";
    const unfinishedUse =
      lifetime.usedRound !== null &&
      lifetime.usedRound > history.completedRounds;
    if (!awaiting && !unfinishedUse) return [];
    return [
      Object.freeze({
        item: lifetime.item,
        cause: lifetime.cause,
        loadedRound: lifetime.loadedRound,
        reason: awaiting
          ? ("awaiting-first-use" as const)
          : ("unfinished-first-use" as const),
      }),
    ];
  });

  return Object.freeze({
    rounds: Object.freeze([
      groupFirstUses(previousUses, previousRound),
      groupFirstUses(currentUses, currentRound),
    ]) as readonly [RoundFirstUseOrigin, RoundFirstUseOrigin],
    changes: Object.freeze({
      added: Object.freeze(added),
      removed: Object.freeze(removed),
      returningWithChangedCause: Object.freeze(returningWithChangedCause),
    }),
    unresolved: Object.freeze(unresolved),
  });
}

import type { ItemRef, SessionEvent } from "./session-events.ts";

export type RoundActivity = {
  readonly round: number;
  readonly completed: boolean;
  readonly userLoads: readonly ItemRef[];
  readonly automaticLoads: readonly ItemRef[];
  readonly unloads: readonly ItemRef[];
  readonly firstUses: readonly ItemRef[];
};

type MutableRoundActivity = {
  round: number;
  completed: boolean;
  userLoads: ItemRef[];
  automaticLoads: ItemRef[];
  unloads: ItemRef[];
  firstUses: ItemRef[];
};

function newRound(round: number): MutableRoundActivity {
  return {
    round,
    completed: false,
    userLoads: [],
    automaticLoads: [],
    unloads: [],
    firstUses: [],
  };
}

function copyItem(item: ItemRef): ItemRef {
  return Object.freeze({ kind: item.kind, id: item.id });
}

/** Project recorded events into immutable round activity, in persisted order. */
export function projectRoundActivity(
  events: readonly SessionEvent[],
): readonly RoundActivity[] {
  const rounds: MutableRoundActivity[] = [];
  const byNumber = new Map<number, MutableRoundActivity>();
  const ensureRound = (number: number) => {
    let activity = byNumber.get(number);
    if (!activity) {
      activity = newRound(number);
      byNumber.set(number, activity);
      rounds.push(activity);
    }
    return activity;
  };

  ensureRound(1);
  for (const event of events) {
    const activity = ensureRound(event.round);
    if (event.type === "load") {
      (event.cause === "user"
        ? activity.userLoads
        : activity.automaticLoads
      ).push(copyItem(event.item));
    } else if (event.type === "unload") {
      activity.unloads.push(copyItem(event.item));
    } else if (event.type === "use") {
      activity.firstUses.push(copyItem(event.item));
    } else {
      activity.completed = true;
      ensureRound(event.round + 1);
    }
  }

  return Object.freeze(
    rounds.map((activity) =>
      Object.freeze({
        round: activity.round,
        completed: activity.completed,
        userLoads: Object.freeze(activity.userLoads),
        automaticLoads: Object.freeze(activity.automaticLoads),
        unloads: Object.freeze(activity.unloads),
        firstUses: Object.freeze(activity.firstUses),
      }),
    ),
  );
}

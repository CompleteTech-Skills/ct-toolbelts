import type { ItemRef, LoadCause, SessionEvent } from "./session-events.ts";

export type RoundOrderEvent =
  | {
      readonly position: number;
      readonly type: "load";
      readonly item: ItemRef;
      readonly cause: LoadCause;
    }
  | {
      readonly position: number;
      readonly type: "unload" | "use";
      readonly item: ItemRef;
    }
  | { readonly position: number; readonly type: "round-end" };

export type EventRoundOrder = {
  readonly round: number;
  readonly completed: boolean;
  readonly events: readonly RoundOrderEvent[];
};

type MutableEventRoundOrder = {
  round: number;
  completed: boolean;
  events: RoundOrderEvent[];
};

function copyItem(item: ItemRef): ItemRef {
  return Object.freeze({ kind: item.kind, id: item.id });
}

/** Preserve persisted event order alongside the grouped round activity. */
export function projectEventRoundOrderLoss(
  events: readonly SessionEvent[],
): readonly EventRoundOrder[] {
  const rounds: MutableEventRoundOrder[] = [];
  const byNumber = new Map<number, MutableEventRoundOrder>();
  const ensureRound = (number: number) => {
    let activity = byNumber.get(number);
    if (!activity) {
      activity = { round: number, completed: false, events: [] };
      byNumber.set(number, activity);
      rounds.push(activity);
    }
    return activity;
  };

  ensureRound(1);
  events.forEach((event, position) => {
    const activity = ensureRound(event.round);
    if (event.type === "load") {
      activity.events.push(
        Object.freeze({
          position,
          type: event.type,
          item: copyItem(event.item),
          cause: event.cause,
        }),
      );
    } else if (event.type === "unload" || event.type === "use") {
      activity.events.push(
        Object.freeze({
          position,
          type: event.type,
          item: copyItem(event.item),
        }),
      );
    } else {
      activity.completed = true;
      activity.events.push(Object.freeze({ position, type: event.type }));
      ensureRound(event.round + 1);
    }
  });

  return Object.freeze(
    rounds.map((activity) =>
      Object.freeze({
        round: activity.round,
        completed: activity.completed,
        events: Object.freeze(activity.events),
      }),
    ),
  );
}

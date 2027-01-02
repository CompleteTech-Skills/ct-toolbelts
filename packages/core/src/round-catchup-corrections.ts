import {
  catchUpSessionEvents,
  type SessionEventReader,
} from "./event-consumer-catchup.ts";
import {
  projectEventRoundOrderLoss,
  type RoundOrderEvent,
} from "./event-round-order-loss.ts";
import { projectRoundActivity, type RoundActivity } from "./round-activity.ts";
import type { SessionEvent } from "./session-events.ts";

export type RoundOrderAction = Exclude<
  RoundOrderEvent,
  { readonly type: "round-end" }
>;

export type RoundOrderCorrection = {
  /** Zero-based index of the first changed action within the round. */
  readonly position: number;
  readonly previousAction: RoundOrderAction;
  readonly currentAction: RoundOrderAction;
};

export type RevisedRoundActivity = {
  readonly round: number;
  /** The round changed from open to completed. */
  readonly newlyCompleted: boolean;
  /** Completion state changed, including a completed round becoming open. */
  readonly completionChanged: boolean;
  /** Loads, unloads, or first uses changed in the round. */
  readonly activityChanged: boolean;
  readonly previous: RoundActivity;
  readonly current: RoundActivity;
};

export type OrderedRevisedRoundActivity = RevisedRoundActivity & {
  /** True when the four grouped arrays stayed equal but action order changed. */
  readonly orderChanged: boolean;
  /** First changed action pair when orderChanged is true; otherwise null. */
  readonly orderCorrection: RoundOrderCorrection | null;
};

export type RoundCatchupCorrections = {
  readonly checkpoint: readonly SessionEvent[];
  readonly rebuildRequired: boolean;
  readonly added: readonly RoundActivity[];
  readonly removed: readonly RoundActivity[];
  readonly revised: readonly RevisedRoundActivity[];
  readonly current: readonly RoundActivity[];
};

export type OrderedRoundCatchupCorrections = Omit<
  RoundCatchupCorrections,
  "revised"
> & {
  readonly revised: readonly OrderedRevisedRoundActivity[];
};

function sameItems(
  left: readonly { kind: string; id: string }[],
  right: readonly { kind: string; id: string }[],
) {
  return (
    left.length === right.length &&
    left.every(
      (item, index) =>
        item.kind === right[index]!.kind && item.id === right[index]!.id,
    )
  );
}

function sameActivity(left: RoundActivity, right: RoundActivity): boolean {
  return (
    sameItems(left.userLoads, right.userLoads) &&
    sameItems(left.automaticLoads, right.automaticLoads) &&
    sameItems(left.unloads, right.unloads) &&
    sameItems(left.firstUses, right.firstUses)
  );
}

function isAction(event: RoundOrderEvent): event is RoundOrderAction {
  return event.type !== "round-end";
}

function sameAction(left: RoundOrderAction, right: RoundOrderAction): boolean {
  if (left.type !== right.type) return false;
  if (left.item.kind !== right.item.kind || left.item.id !== right.item.id)
    return false;
  return (
    left.type !== "load" ||
    (right.type === "load" && left.cause === right.cause)
  );
}

function firstOrderCorrection(
  previousEvents: readonly RoundOrderEvent[],
  currentEvents: readonly RoundOrderEvent[],
): RoundOrderCorrection | null {
  const previousActions = previousEvents.filter(isAction);
  const currentActions = currentEvents.filter(isAction);
  const length = Math.min(previousActions.length, currentActions.length);
  for (let position = 0; position < length; position++) {
    const previousAction = previousActions[position]!;
    const currentAction = currentActions[position]!;
    if (!sameAction(previousAction, currentAction)) {
      return Object.freeze({
        position,
        previousAction,
        currentAction,
      });
    }
  }
  return null;
}

/** Compare projected round activity before and after a session event refresh. */
export async function getRoundCatchupCorrections(o: {
  events: SessionEventReader;
  checkpoint?: readonly SessionEvent[];
}): Promise<RoundCatchupCorrections> {
  const catchup = await catchUpSessionEvents(o);
  const previous = projectRoundActivity(o.checkpoint ?? []);
  const current = projectRoundActivity(catchup.checkpoint);
  const previousByRound = new Map(
    previous.map((activity) => [activity.round, activity]),
  );
  const currentByRound = new Map(
    current.map((activity) => [activity.round, activity]),
  );
  const added = current.filter(
    (activity) => !previousByRound.has(activity.round),
  );
  const removed = previous.filter(
    (activity) => !currentByRound.has(activity.round),
  );
  const revised: RevisedRoundActivity[] = [];

  for (const oldActivity of previous) {
    const nextActivity = currentByRound.get(oldActivity.round);
    if (!nextActivity) continue;
    const completionChanged = oldActivity.completed !== nextActivity.completed;
    const newlyCompleted = !oldActivity.completed && nextActivity.completed;
    const activityChanged = !sameActivity(oldActivity, nextActivity);
    if (completionChanged || activityChanged) {
      revised.push(
        Object.freeze({
          round: oldActivity.round,
          newlyCompleted,
          completionChanged,
          activityChanged,
          previous: oldActivity,
          current: nextActivity,
        }),
      );
    }
  }

  return Object.freeze({
    checkpoint: catchup.checkpoint,
    rebuildRequired: catchup.rebuildRequired,
    added: Object.freeze(added),
    removed: Object.freeze(removed),
    revised: Object.freeze(revised),
    current,
  });
}

/**
 * Compare projected round activity and within-round action order from a single
 * session event reader snapshot.
 */
export async function getOrderedRoundCatchupCorrections(o: {
  events: SessionEventReader;
  checkpoint?: readonly SessionEvent[];
}): Promise<OrderedRoundCatchupCorrections> {
  const prior = o.checkpoint ?? [];
  const catchup = await catchUpSessionEvents(o);
  const previous = projectRoundActivity(prior);
  const current = projectRoundActivity(catchup.checkpoint);
  const previousOrderByRound = new Map(
    projectEventRoundOrderLoss(prior).map((round) => [
      round.round,
      round.events,
    ]),
  );
  const currentOrderByRound = new Map(
    projectEventRoundOrderLoss(catchup.checkpoint).map((round) => [
      round.round,
      round.events,
    ]),
  );
  const previousByRound = new Map(
    previous.map((activity) => [activity.round, activity]),
  );
  const currentByRound = new Map(
    current.map((activity) => [activity.round, activity]),
  );
  const added = current.filter(
    (activity) => !previousByRound.has(activity.round),
  );
  const removed = previous.filter(
    (activity) => !currentByRound.has(activity.round),
  );
  const revised: OrderedRevisedRoundActivity[] = [];

  for (const oldActivity of previous) {
    const nextActivity = currentByRound.get(oldActivity.round);
    if (!nextActivity) continue;
    const completionChanged = oldActivity.completed !== nextActivity.completed;
    const newlyCompleted = !oldActivity.completed && nextActivity.completed;
    const activityChanged = !sameActivity(oldActivity, nextActivity);
    const orderCorrection = activityChanged
      ? null
      : firstOrderCorrection(
          previousOrderByRound.get(oldActivity.round) ?? [],
          currentOrderByRound.get(oldActivity.round) ?? [],
        );
    const orderChanged = orderCorrection !== null;
    if (completionChanged || activityChanged || orderChanged) {
      revised.push(
        Object.freeze({
          round: oldActivity.round,
          newlyCompleted,
          completionChanged,
          activityChanged,
          orderChanged,
          orderCorrection,
          previous: oldActivity,
          current: nextActivity,
        }),
      );
    }
  }

  return Object.freeze({
    checkpoint: catchup.checkpoint,
    rebuildRequired: catchup.rebuildRequired,
    added: Object.freeze(added),
    removed: Object.freeze(removed),
    revised: Object.freeze(revised),
    current,
  });
}

import {
  catchUpSessionEvents,
  type SessionEventReader,
} from "./event-consumer-catchup.ts";
import { projectRoundActivity, type RoundActivity } from "./round-activity.ts";
import type { SessionEvent } from "./session-events.ts";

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

export type RoundCatchupCorrections = {
  readonly checkpoint: readonly SessionEvent[];
  readonly rebuildRequired: boolean;
  readonly added: readonly RoundActivity[];
  readonly removed: readonly RoundActivity[];
  readonly revised: readonly RevisedRoundActivity[];
  readonly current: readonly RoundActivity[];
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

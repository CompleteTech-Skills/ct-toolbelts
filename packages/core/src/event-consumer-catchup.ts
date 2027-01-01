import type { SessionEvent } from "./session-events.ts";

export type SessionEventReader = {
  refresh(): Promise<readonly SessionEvent[]>;
};

export type SessionEventCatchup = {
  /** Latest complete history, to retain in the caller's memory for next time. */
  readonly checkpoint: readonly SessionEvent[];
  /** New records when the prior checkpoint is still a prefix; empty on a gap. */
  readonly newEvents: readonly SessionEvent[];
  /** True when the consumer must rebuild its derived state from checkpoint. */
  readonly rebuildRequired: boolean;
};

function sameEvent(left: SessionEvent, right: SessionEvent): boolean {
  if (
    left.type !== right.type ||
    left.time !== right.time ||
    left.round !== right.round
  )
    return false;
  if (left.type === "round-end" || right.type === "round-end")
    return left.type === right.type;
  if (left.item.kind !== right.item.kind || left.item.id !== right.item.id)
    return false;
  return (
    left.type !== "load" ||
    (right.type === "load" && left.cause === right.cause)
  );
}

function copyEvent(event: SessionEvent): SessionEvent {
  if (event.type === "round-end")
    return {
      type: "round-end",
      time: event.time,
      round: event.round,
    };
  const item = { kind: event.item.kind, id: event.item.id };
  if (event.type === "load")
    return {
      type: "load",
      item,
      cause: event.cause,
      time: event.time,
      round: event.round,
    };
  return {
    type: event.type,
    item,
    time: event.time,
    round: event.round,
  };
}

function snapshotEvent(event: SessionEvent): SessionEvent {
  const copy = copyEvent(event);
  if (copy.type === "round-end") return Object.freeze(copy);
  Object.freeze(copy.item);
  return Object.freeze(copy);
}

/** Refresh the event log and resume only when the full prior history is intact. */
export async function catchUpSessionEvents(o: {
  events: SessionEventReader;
  checkpoint?: readonly SessionEvent[];
}): Promise<SessionEventCatchup> {
  // Refresh can change the caller's values immediately. Array.from visits
  // missing positions so every() cannot skip a gap in the original history.
  const prior = Array.from(o.checkpoint ?? [], (event) =>
    event ? copyEvent(event) : undefined,
  );
  const refreshed = await o.events.refresh();
  // Array.from visits holes so an incomplete refreshed array is rejected
  // with the missing position before publishing a checkpoint or new events.
  const current = Array.from(refreshed, (event, index) => {
    if (!event || typeof event !== "object") {
      throw new TypeError(
        `Refreshed session event history is missing position ${index}`,
      );
    }
    return snapshotEvent(event);
  });
  const prefixMatches =
    prior.length <= current.length &&
    prior.every(
      (event, index) =>
        event !== undefined && sameEvent(event, current[index]!),
    );
  const checkpoint = Object.freeze(current);
  return Object.freeze({
    checkpoint,
    newEvents: Object.freeze(
      prefixMatches ? current.slice(prior.length).map(copyEvent) : [],
    ),
    rebuildRequired: !prefixMatches,
  });
}

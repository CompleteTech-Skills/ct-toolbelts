import type { SessionEvent } from "./session-events.ts";

/** Copy only the session event fields into a frozen snapshot. */
export function copyRoundSeekEvent(event: SessionEvent): SessionEvent {
  if (event.type === "round-end") {
    return Object.freeze({
      type: "round-end",
      time: event.time,
      round: event.round,
    });
  }
  const item = Object.freeze({
    kind: event.item.kind,
    id: event.item.id,
  });
  if (event.type === "load") {
    return Object.freeze({
      type: "load",
      item,
      cause: event.cause,
      time: event.time,
      round: event.round,
    });
  }
  return Object.freeze({
    type: event.type,
    item,
    time: event.time,
    round: event.round,
  });
}

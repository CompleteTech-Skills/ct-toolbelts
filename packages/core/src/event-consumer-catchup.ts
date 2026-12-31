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

/** Refresh the event log and resume only when the full prior history is intact. */
export async function catchUpSessionEvents(o: {
  events: SessionEventReader;
  checkpoint?: readonly SessionEvent[];
}): Promise<SessionEventCatchup> {
  const current = await o.events.refresh();
  const prior = o.checkpoint ?? [];
  const prefixMatches =
    prior.length <= current.length &&
    prior.every((event, index) => sameEvent(event, current[index]!));
  const checkpoint = Object.freeze([...current]);
  return Object.freeze({
    checkpoint,
    newEvents: Object.freeze(prefixMatches ? current.slice(prior.length) : []),
    rebuildRequired: !prefixMatches,
  });
}

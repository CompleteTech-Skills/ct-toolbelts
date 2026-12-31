import type { ItemRef, LoadCause, SessionEvent } from "./session-events.ts";

export type EventItemRoundFilter =
  | { action: "load"; cause?: LoadCause }
  | { action: "first-use" | "unload" }
  | { action?: undefined };

export type EventItemRoundResult =
  | { status: "missing" }
  | {
      status: "unfinished" | "completed";
      round: number;
      events: readonly SessionEvent[];
    };

export type EventItemRoundSeek = {
  previous(
    item: ItemRef,
    beforeRound: number,
    filter?: EventItemRoundFilter,
  ): EventItemRoundResult;
  next(
    item: ItemRef,
    afterRound: number,
    filter?: EventItemRoundFilter,
  ): EventItemRoundResult;
  append(event: SessionEvent): void;
};

type IndexedRound = {
  round: number;
  events: SessionEvent[];
};

function itemKey(item: ItemRef): string {
  return `${item.kind}\0${item.id}`;
}

function copyEvent(event: SessionEvent): SessionEvent {
  if (event.type === "round-end") return Object.freeze({ ...event });
  return Object.freeze({ ...event, item: Object.freeze({ ...event.item }) });
}

function matches(
  event: SessionEvent,
  filter: EventItemRoundFilter | undefined,
): boolean {
  if (!filter) return true;
  if (filter.action === "load")
    return (
      event.type === "load" && (!filter.cause || event.cause === filter.cause)
    );
  if (filter.action === "first-use") return event.type === "use";
  if (filter.action === "unload") return event.type === "unload";
  return true;
}

/** Index validated events for previous and next rounds involving an exact item. */
export function createEventItemRoundSeek(
  history: readonly SessionEvent[],
): EventItemRoundSeek {
  const indexed = new Map<string, IndexedRound[]>();
  const completed = new Set<number>();

  function add(input: SessionEvent): void {
    const event = copyEvent(input);
    if (event.type === "round-end") {
      completed.add(event.round);
      return;
    }
    const key = itemKey(event.item);
    let rounds = indexed.get(key);
    if (!rounds) {
      rounds = [];
      indexed.set(key, rounds);
    }
    let current = rounds.at(-1);
    if (!current || current.round !== event.round) {
      current = { round: event.round, events: [] };
      rounds.push(current);
    }
    current.events.push(event);
  }

  for (const event of history) add(event);

  function find(
    item: ItemRef,
    roundLimit: number,
    direction: "previous" | "next",
    filter: EventItemRoundFilter | undefined,
  ): EventItemRoundResult {
    if (!Number.isSafeInteger(roundLimit) || roundLimit < 0)
      return { status: "missing" };
    const rounds = indexed.get(itemKey(item));
    if (!rounds) return { status: "missing" };
    const candidates = direction === "previous" ? rounds.toReversed() : rounds;
    for (const candidate of candidates) {
      if (
        direction === "previous"
          ? candidate.round >= roundLimit
          : candidate.round <= roundLimit
      )
        continue;
      const events = candidate.events.filter((event) => matches(event, filter));
      if (events.length === 0) continue;
      return {
        status: completed.has(candidate.round) ? "completed" : "unfinished",
        round: candidate.round,
        events: Object.freeze(events.map(copyEvent)),
      };
    }
    return { status: "missing" };
  }

  return {
    previous(item, beforeRound, filter) {
      return find(item, beforeRound, "previous", filter);
    },
    next(item, afterRound, filter) {
      return find(item, afterRound, "next", filter);
    },
    append(event) {
      add(event);
    },
  };
}

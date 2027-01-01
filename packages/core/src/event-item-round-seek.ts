import { copyRoundSeekEvent } from "./round-seek-event-copy.ts";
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
  /** Return the comparisons and event checks made by the most recent lookup. */
  getLastLookupSteps(): number;
};

type IndexedRound = {
  round: number;
  events: SessionEvent[];
};

type ItemRounds = {
  all: IndexedRound[];
  load: IndexedRound[];
  userLoad: IndexedRound[];
  automaticLoad: IndexedRound[];
  firstUse: IndexedRound[];
  unload: IndexedRound[];
};

function itemKey(item: ItemRef): string {
  return `${item.kind}\0${item.id}`;
}

function indexFor(item: ItemRounds, event: SessionEvent): IndexedRound[] {
  if (event.type === "load")
    return event.cause === "user" ? item.userLoad : item.automaticLoad;
  if (event.type === "use") return item.firstUse;
  return item.unload;
}

function filterIndex(
  item: ItemRounds,
  filter: EventItemRoundFilter | undefined,
) {
  if (!filter) return item.all;
  if (filter.action === "load") {
    if (filter.cause === "user") return item.userLoad;
    if (filter.cause === "automatic") return item.automaticLoad;
    return item.load;
  }
  if (filter.action === "first-use") return item.firstUse;
  if (filter.action === "unload") return item.unload;
  return item.all;
}

/** Index validated events for previous and next rounds involving an exact item. */
export function createEventItemRoundSeek(
  history: readonly SessionEvent[],
): EventItemRoundSeek {
  const indexed = new Map<string, ItemRounds>();
  const completed = new Set<number>();
  let lastRound = 0;
  let lastLookupSteps = 0;

  function addTo(list: IndexedRound[], round: number, event: SessionEvent) {
    let current = list.at(-1);
    if (!current || current.round !== round) {
      current = { round, events: [] };
      list.push(current);
    }
    current.events.push(event);
  }

  function add(input: SessionEvent): void {
    const event = copyRoundSeekEvent(input);
    // Even an empty round advances the shared order used by binary search.
    if (
      !Number.isSafeInteger(event.round) ||
      event.round < 1 ||
      event.round < lastRound ||
      completed.has(event.round)
    )
      throw new TypeError("Invalid session event round");
    lastRound = event.round;

    if (event.type === "round-end") {
      completed.add(event.round);
      return;
    }
    const key = itemKey(event.item);
    let rounds = indexed.get(key);
    if (!rounds) {
      rounds = {
        all: [],
        load: [],
        userLoad: [],
        automaticLoad: [],
        firstUse: [],
        unload: [],
      };
      indexed.set(key, rounds);
    }
    addTo(rounds.all, event.round, event);
    if (event.type === "load") addTo(rounds.load, event.round, event);
    addTo(indexFor(rounds, event), event.round, event);
  }

  for (const event of history) add(event);

  function find(
    item: ItemRef,
    roundLimit: number,
    direction: "previous" | "next",
    filter: EventItemRoundFilter | undefined,
  ): EventItemRoundResult {
    lastLookupSteps = 0;
    if (!Number.isSafeInteger(roundLimit) || roundLimit < 0)
      return { status: "missing" };
    const rounds = indexed.get(itemKey(item));
    if (!rounds) return { status: "missing" };
    const candidates = filterIndex(rounds, filter);

    // Find the first round strictly greater than the boundary.
    let low = 0;
    let high = candidates.length;
    while (low < high) {
      lastLookupSteps++;
      const middle = low + Math.floor((high - low) / 2);
      if (
        direction === "previous"
          ? candidates[middle]!.round < roundLimit
          : candidates[middle]!.round <= roundLimit
      )
        low = middle + 1;
      else high = middle;
    }
    let position = direction === "previous" ? low - 1 : low;
    if (direction === "next" && position >= candidates.length)
      return { status: "missing" };

    // Each filtered index contains only rounds with matching events.
    while (position >= 0 && position < candidates.length) {
      const candidate = candidates[position]!;
      const events = filter
        ? candidate.events.filter((event) => {
            lastLookupSteps++;
            if (filter.action === "load")
              return (
                event.type === "load" &&
                (!filter.cause || event.cause === filter.cause)
              );
            if (filter.action === "first-use") return event.type === "use";
            if (filter.action === "unload") return event.type === "unload";
            return true;
          })
        : candidate.events;
      if (events.length > 0)
        return {
          status: completed.has(candidate.round) ? "completed" : "unfinished",
          round: candidate.round,
          events: Object.freeze(events.map(copyRoundSeekEvent)),
        };
      position += direction === "previous" ? -1 : 1;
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
    getLastLookupSteps() {
      return lastLookupSteps;
    },
  };
}

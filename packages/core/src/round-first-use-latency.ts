import type { ItemRef, LoadCause, SessionEvent } from "./session-events.ts";

export type RoundFirstUseState =
  "used" | "unloaded-unused" | "awaiting-first-use";

export type RoundFirstUseLatency = {
  readonly item: ItemRef;
  readonly cause: LoadCause;
  readonly loadedRound: number;
  readonly loadedTime: string;
  readonly firstUseRound: number | null;
  readonly firstUseTime: string | null;
  readonly completedRoundsToFirstUse: number | null;
  readonly state: RoundFirstUseState;
};

type MutableLoad = {
  item: ItemRef;
  cause: LoadCause;
  loadedRound: number;
  loadedTime: string;
  firstUseRound: number | null;
  firstUseTime: string | null;
  unloaded: boolean;
};

function itemKey(item: ItemRef): string {
  return `${item.kind}\0${item.id}`;
}

function invalid(): never {
  throw new TypeError("Invalid session event history");
}

/** Return event metadata for each load in append order, paired with its first use. */
export function summarizeRoundFirstUseLatency(
  events: readonly SessionEvent[],
): readonly RoundFirstUseLatency[] {
  if (!Array.isArray(events)) invalid();

  const active = new Map<string, MutableLoad>();
  const loads: MutableLoad[] = [];
  let expectedRound = 1;

  for (const event of events) {
    if (!event || typeof event !== "object" || event.round !== expectedRound)
      invalid();

    if (event.type === "load") {
      const key = itemKey(event.item);
      if (!active.has(key)) {
        const load: MutableLoad = {
          item: Object.freeze({ kind: event.item.kind, id: event.item.id }),
          cause: event.cause,
          loadedRound: event.round,
          loadedTime: event.time,
          firstUseRound: null,
          firstUseTime: null,
          unloaded: false,
        };
        active.set(key, load);
        loads.push(load);
      }
    } else if (event.type === "use") {
      const load = active.get(itemKey(event.item));
      if (!load) invalid();
      if (load.firstUseRound === null) {
        load.firstUseRound = event.round;
        load.firstUseTime = event.time;
      }
    } else if (event.type === "unload") {
      const key = itemKey(event.item);
      const load = active.get(key);
      if (load) {
        load.unloaded = true;
        active.delete(key);
      }
    } else if (event.type === "round-end") {
      expectedRound++;
    } else {
      invalid();
    }
  }

  return Object.freeze(
    loads.map((load) => {
      const state: RoundFirstUseState =
        load.firstUseRound !== null
          ? "used"
          : load.unloaded
            ? "unloaded-unused"
            : "awaiting-first-use";
      return Object.freeze({
        item: load.item,
        cause: load.cause,
        loadedRound: load.loadedRound,
        loadedTime: load.loadedTime,
        firstUseRound: load.firstUseRound,
        firstUseTime: load.firstUseTime,
        completedRoundsToFirstUse:
          load.firstUseRound === null
            ? null
            : load.firstUseRound - load.loadedRound,
        state,
      });
    }),
  );
}

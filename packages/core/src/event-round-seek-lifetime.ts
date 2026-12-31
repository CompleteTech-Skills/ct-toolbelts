import type { ItemRef, LoadCause, SessionEvent } from "./session-events.ts";
import type { RoundSeekResult } from "./event-log-round-seek.ts";

export type ActiveLoadReference = {
  readonly item: ItemRef;
  readonly cause: LoadCause;
  readonly loadedRound: number;
};

export type RoundSeekLifetimeResult =
  | { readonly status: "missing" }
  | {
      readonly status: "unfinished" | "completed";
      readonly loads: readonly {
        readonly item: ItemRef;
        readonly load: ActiveLoadReference | null;
      }[];
    };

export type EventRoundSeekLifetime = {
  getActiveLoads(
    round: number,
    references: readonly ItemRef[],
  ): RoundSeekLifetimeResult;
  append(event: SessionEvent): void;
};

type Lifetime = {
  readonly item: ItemRef;
  readonly cause: LoadCause;
  readonly loadedRound: number;
  unloadedRound: number | null;
};

const kinds = ["skill", "tool", "belt"] as const;
const keyOf = (item: ItemRef) => `${item.kind}\0${item.id}`;

function copyEvent(value: unknown): SessionEvent {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("Invalid session event");
  const event = value as Record<string, unknown>;
  const type = event.type;
  const expected =
    type === "round-end"
      ? ["type", "time", "round"]
      : type === "load"
        ? ["type", "item", "cause", "time", "round"]
        : type === "use" || type === "unload"
          ? ["type", "item", "time", "round"]
          : [];
  if (
    expected.length === 0 ||
    Object.keys(event).length !== expected.length ||
    !expected.every((field) => Object.hasOwn(event, field)) ||
    typeof event.time !== "string" ||
    !Number.isFinite(Date.parse(event.time)) ||
    new Date(event.time).toISOString() !== event.time ||
    !Number.isSafeInteger(event.round) ||
    (event.round as number) < 1
  )
    throw new TypeError("Invalid session event");
  if (type === "round-end")
    return Object.freeze({
      type,
      time: event.time,
      round: event.round as number,
    });
  const item = event.item;
  if (!item || typeof item !== "object" || Array.isArray(item))
    throw new TypeError("Invalid session event");
  const ref = item as Record<string, unknown>;
  if (
    Object.keys(ref).length !== 2 ||
    !Object.hasOwn(ref, "kind") ||
    !Object.hasOwn(ref, "id") ||
    typeof ref.kind !== "string" ||
    !kinds.includes(ref.kind as ItemRef["kind"]) ||
    typeof ref.id !== "string" ||
    ref.id.length === 0 ||
    ref.id.length > 300 ||
    /[\s\u0000-\u001f\u007f-\u009f]/u.test(ref.id)
  )
    throw new TypeError("Invalid session event");
  const copiedItem = Object.freeze({
    kind: ref.kind as ItemRef["kind"],
    id: ref.id,
  });
  const base = {
    item: copiedItem,
    time: event.time,
    round: event.round as number,
  };
  if (type === "load") {
    if (event.cause !== "user" && event.cause !== "automatic")
      throw new TypeError("Invalid session event");
    return Object.freeze({ type, ...base, cause: event.cause });
  }
  return Object.freeze({ type: type as "use" | "unload", ...base });
}

/** Index load lifetimes once and query which ones cross a round boundary. */
export function createEventRoundSeekLifetime(
  history: readonly SessionEvent[],
): EventRoundSeekLifetime {
  const lifetimes = new Map<string, Lifetime[]>();
  const active = new Map<string, Lifetime>();
  let round = 1;
  let completedRounds = 0;

  function add(value: SessionEvent) {
    const event = copyEvent(value);
    if (event.round !== round)
      throw new TypeError("Invalid session event history");
    if (event.type === "round-end") {
      completedRounds++;
      round++;
      return;
    }
    const key = keyOf(event.item);
    if (event.type === "load") {
      let lifetime = active.get(key);
      if (!lifetime) {
        lifetime = {
          item: event.item,
          cause: event.cause,
          loadedRound: event.round,
          unloadedRound: null,
        };
        const byItem = lifetimes.get(key) ?? [];
        byItem.push(lifetime);
        lifetimes.set(key, byItem);
        active.set(key, lifetime);
      }
    } else if (event.type === "unload") {
      const lifetime = active.get(key);
      if (!lifetime) throw new TypeError("Invalid session event history");
      lifetime.unloadedRound = event.round;
      active.delete(key);
    } else if (!active.has(key)) {
      throw new TypeError("Invalid session event history");
    }
  }

  for (const event of history) add(event);

  return {
    getActiveLoads(requestedRound, references) {
      if (
        !Number.isSafeInteger(requestedRound) ||
        requestedRound < 1 ||
        requestedRound > round
      )
        return { status: "missing" };
      const status: RoundSeekResult["status"] =
        requestedRound <= completedRounds ? "completed" : "unfinished";
      const loads = references.map((value) => {
        const referenceEvent = copyEvent({
          type: "use",
          item: value,
          time: "2000-01-01T00:00:00.000Z",
          round: 1,
        });
        if (referenceEvent.type !== "use")
          throw new TypeError("Invalid item reference");
        const item = referenceEvent.item;
        const historyForItem = lifetimes.get(keyOf(item)) ?? [];
        let low = 0;
        let high = historyForItem.length;
        while (low < high) {
          const mid = (low + high) >>> 1;
          if (historyForItem[mid]!.loadedRound < requestedRound) low = mid + 1;
          else high = mid;
        }
        const candidate = historyForItem[low - 1];
        const load =
          candidate &&
          (candidate.unloadedRound === null ||
            candidate.unloadedRound >= requestedRound)
            ? Object.freeze({
                item: candidate.item,
                cause: candidate.cause,
                loadedRound: candidate.loadedRound,
              })
            : null;
        return Object.freeze({ item, load });
      });
      return { status, loads: Object.freeze(loads) };
    },
    append(event) {
      add(event);
    },
  };
}

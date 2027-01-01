import type { ItemRef, LoadCause, SessionEvent } from "./session-events.ts";

export type RoundOpeningEntry = {
  readonly item: ItemRef;
  readonly eventPosition: number;
  readonly cause: LoadCause;
};

export type RoundOpeningState = {
  readonly round: number;
  readonly completed: boolean;
  readonly opening: readonly RoundOpeningEntry[];
  readonly added: readonly RoundOpeningEntry[];
  readonly closing: readonly RoundOpeningEntry[];
};

const kinds = ["skill", "tool", "belt"] as const;

function invalid(): never {
  throw new TypeError("Invalid session event");
}

function itemKey(item: ItemRef): string {
  return `${item.kind}\0${item.id}`;
}

function copyItem(value: unknown): ItemRef {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const source = value as Record<string, unknown>;
  if (
    Object.keys(source).length !== 2 ||
    !Object.hasOwn(source, "kind") ||
    !Object.hasOwn(source, "id")
  ) {
    invalid();
  }
  const { kind, id } = source;
  if (
    typeof kind !== "string" ||
    !kinds.includes(kind as ItemRef["kind"]) ||
    typeof id !== "string" ||
    id.length === 0 ||
    id.length > 300 ||
    /[\s\u0000-\u001f\u007f-\u009f]/u.test(id)
  ) {
    invalid();
  }
  return Object.freeze({ kind: kind as ItemRef["kind"], id });
}

function readEvent(value: unknown): SessionEvent {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const source = value as Record<string, unknown>;
  if (typeof source.type !== "string") invalid();
  const type = source.type;
  const expected =
    type === "round-end"
      ? ["type", "time", "round"]
      : type === "load"
        ? ["type", "item", "cause", "time", "round"]
        : type === "unload" || type === "use"
          ? ["type", "item", "time", "round"]
          : [];
  if (
    expected.length === 0 ||
    Object.keys(source).length !== expected.length ||
    !expected.every((key) => Object.hasOwn(source, key))
  ) {
    invalid();
  }
  const { time, round } = source;
  if (
    typeof time !== "string" ||
    !Number.isFinite(Date.parse(time)) ||
    new Date(time).toISOString() !== time ||
    !Number.isSafeInteger(round) ||
    (round as number) < 1
  ) {
    invalid();
  }
  const base = { time, round: round as number };
  if (type === "round-end") return Object.freeze({ type, ...base });
  const item = copyItem(source.item);
  if (type === "load") {
    if (source.cause !== "user" && source.cause !== "automatic") invalid();
    return Object.freeze({ type, item, cause: source.cause, ...base });
  }
  return Object.freeze({ type: type as "use" | "unload", item, ...base });
}

function snapshot(active: Map<string, RoundOpeningEntry>) {
  return Object.freeze(Array.from(active.values(), (entry) => entry));
}

/** Replay a selected round's loaded set from session events in append order. */
export function replayRoundOpeningState(
  events: readonly SessionEvent[],
  round: number,
): RoundOpeningState {
  if (!Array.isArray(events)) invalid();
  if (!Number.isSafeInteger(round) || round < 1) {
    throw new RangeError("Round must be a positive safe integer");
  }

  const active = new Map<string, RoundOpeningEntry>();
  let expectedRound = 1;
  let opening: readonly RoundOpeningEntry[] | null = null;
  let openingKeys: Set<string> | null = null;
  let added = new Map<string, RoundOpeningEntry>();
  let completed = false;
  let found = false;
  let closing: readonly RoundOpeningEntry[] | null = null;

  for (let position = 0; position < events.length; position++) {
    const event = readEvent(events[position]);
    if (event.round !== expectedRound) invalid();

    if (event.round === round && opening === null) {
      opening = snapshot(active);
      openingKeys = new Set(active.keys());
      found = true;
    }

    if (event.type === "load") {
      const key = itemKey(event.item);
      if (!active.has(key)) {
        const entry = Object.freeze({
          item: event.item,
          eventPosition: position,
          cause: event.cause,
        });
        active.set(key, entry);
        if (
          event.round === round &&
          !openingKeys?.has(key) &&
          !added.has(key)
        ) {
          added.set(key, entry);
        }
      }
    } else if (event.type === "unload") {
      active.delete(itemKey(event.item));
    } else if (event.type === "round-end") {
      if (event.round === round) {
        completed = true;
        closing = snapshot(active);
      }
      expectedRound++;
    }
  }

  if (!found) {
    if (round === expectedRound) {
      opening = snapshot(active);
      found = true;
    } else {
      throw new RangeError("Round is not present in the event history");
    }
  }

  return Object.freeze({
    round,
    completed,
    opening: opening!,
    added: Object.freeze(Array.from(added.values())),
    closing: closing ?? snapshot(active),
  });
}

import type { ItemRef, LoadCause, SessionEvent } from "./session-events.ts";

export type ActiveItemOverlapEntry = {
  readonly item: ItemRef;
  readonly cause: LoadCause;
  readonly loadedAt: number;
  readonly loadedRound: number;
  readonly carriedFromPreviousRound: boolean;
};

export type RoundOverlapSpan = {
  readonly startPosition: number;
  readonly endPosition: number;
  readonly active: readonly ActiveItemOverlapEntry[];
};

export type RoundOverlap = {
  readonly round: number;
  readonly completed: boolean;
  readonly spans: readonly RoundOverlapSpan[];
};

export type RoundOverlapHistory = {
  readonly completedRounds: number;
  readonly currentRound: number;
  readonly rounds: readonly RoundOverlap[];
  readonly openRound: RoundOverlap | null;
};

const kinds = ["skill", "tool", "belt"] as const;

const ownKeys = (value: Record<string, unknown>, expected: readonly string[]) =>
  Object.keys(value).length === expected.length &&
  expected.every((key) => Object.hasOwn(value, key));

function invalid(): never {
  throw new TypeError("Invalid session event");
}

function itemKey(item: ItemRef): string {
  return `${item.kind}\0${item.id}`;
}

function copyItem(value: unknown): ItemRef {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const source = value as Record<string, unknown>;
  if (!ownKeys(source, ["kind", "id"])) invalid();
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
        : type === "use" || type === "unload"
          ? ["type", "item", "time", "round"]
          : [];
  if (!expected.length || !ownKeys(source, expected)) invalid();
  const { time, round } = source;
  if (
    typeof time !== "string" ||
    !Number.isFinite(Date.parse(time)) ||
    new Date(time).toISOString() !== time
  ) {
    invalid();
  }
  if (!Number.isSafeInteger(round) || (round as number) < 1) invalid();
  const base = { time, round: round as number };
  if (type === "round-end") return Object.freeze({ type, ...base });
  const item = copyItem(source.item);
  if (type === "load") {
    if (source.cause !== "user" && source.cause !== "automatic") invalid();
    return Object.freeze({ type, item, cause: source.cause, ...base });
  }
  return Object.freeze({ type: type as "use" | "unload", item, ...base });
}

type ActiveState = {
  readonly item: ItemRef;
  readonly cause: LoadCause;
  readonly loadedAt: number;
  readonly loadedRound: number;
};

function snapshotActive(
  active: Map<string, ActiveState>,
  round: number,
): readonly ActiveItemOverlapEntry[] {
  return Object.freeze(
    Array.from(active.values(), (entry) =>
      Object.freeze({
        item: entry.item,
        cause: entry.cause,
        loadedAt: entry.loadedAt,
        loadedRound: entry.loadedRound,
        carriedFromPreviousRound: entry.loadedRound < round,
      }),
    ),
  );
}

function flushSpan(
  spans: RoundOverlapSpan[],
  startPosition: number,
  endPosition: number,
  active: Map<string, ActiveState>,
  round: number,
  allowZeroLength: boolean,
): void {
  if (active.size === 0) return;
  if (!allowZeroLength && endPosition <= startPosition) return;
  spans.push(
    Object.freeze({
      startPosition,
      endPosition,
      active: snapshotActive(active, round),
    }),
  );
}

/**
 * Project validated SessionEvent records into per-round presence spans bounded
 * by 0-based event positions in the original log.
 *
 * Each span records the item identities (`kind` + `id`) and original load
 * causes that were active together across `[startPosition, endPosition)`.
 * Active state carries across completed rounds, redundant loads/unloads do not
 * split spans, and `use` events do not alter presence so presence is never
 * treated as proof of use. Any events after the last `round-end` are returned
 * separately in `openRound`.
 */
export function projectRoundOverlapHistory(
  events: readonly SessionEvent[],
): RoundOverlapHistory {
  if (!Array.isArray(events)) invalid();

  const active = new Map<string, ActiveState>();
  const completedRoundsList: RoundOverlap[] = [];

  let nextRound = 1;
  let completedRounds = 0;
  let currentRoundStart: number | null = null;
  let currentSpans: RoundOverlapSpan[] = [];
  let spanStart = 0;

  for (let position = 0; position < events.length; position += 1) {
    const event = readEvent(events[position]);
    if (event.round !== nextRound) invalid();

    if (currentRoundStart === null) {
      currentRoundStart = position;
      currentSpans = [];
      spanStart = position;
    }

    if (event.type === "load") {
      const key = itemKey(event.item);
      if (!active.has(key)) {
        flushSpan(currentSpans, spanStart, position, active, nextRound, false);
        active.set(key, {
          item: event.item,
          cause: event.cause,
          loadedAt: position,
          loadedRound: event.round,
        });
        spanStart = position;
      }
    } else if (event.type === "unload") {
      const key = itemKey(event.item);
      if (active.has(key)) {
        flushSpan(currentSpans, spanStart, position, active, nextRound, false);
        active.delete(key);
        spanStart = position;
      }
    } else if (event.type === "use") {
      if (!active.has(itemKey(event.item))) invalid();
    } else {
      flushSpan(
        currentSpans,
        spanStart,
        position,
        active,
        nextRound,
        currentSpans.length === 0,
      );
      completedRoundsList.push(
        Object.freeze({
          round: nextRound,
          completed: true,
          spans: Object.freeze(currentSpans),
        }),
      );
      completedRounds = nextRound;
      nextRound += 1;
      currentRoundStart = null;
      currentSpans = [];
    }
  }

  let openRound: RoundOverlap | null = null;
  if (currentRoundStart !== null) {
    flushSpan(
      currentSpans,
      spanStart,
      events.length,
      active,
      nextRound,
      currentSpans.length === 0,
    );
    openRound = Object.freeze({
      round: nextRound,
      completed: false,
      spans: Object.freeze(currentSpans),
    });
  }

  return Object.freeze({
    completedRounds,
    currentRound: nextRound,
    rounds: Object.freeze(completedRoundsList),
    openRound,
  });
}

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
  const { type } = source;
  if (typeof type !== "string") invalid();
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
    const { cause } = source;
    if (cause !== "user" && cause !== "automatic") invalid();
    return Object.freeze({ type, item, cause, ...base });
  }
  return Object.freeze({ type: type as "use" | "unload", item, ...base });
}

type ActiveState = {
  readonly item: ItemRef;
  readonly cause: LoadCause;
  readonly loadedAt: number;
  readonly loadedRound: number;
  used: boolean;
};

type ActiveLoads = ReadonlyMap<string, Readonly<ActiveState>>;

/** @internal Capture presence without exposing mutable use state. */
export function snapshotActiveItem(
  entry: Readonly<ActiveState>,
  round: number,
): ActiveItemOverlapEntry {
  return Object.freeze({
    item: entry.item,
    cause: entry.cause,
    loadedAt: entry.loadedAt,
    loadedRound: entry.loadedRound,
    carriedFromPreviousRound: entry.loadedRound < round,
  });
}

type LoadVisitor = {
  beforeChange?(position: number, round: number, active: ActiveLoads): void;
  firstUse?(
    position: number,
    round: number,
    active: ActiveLoads,
    target: Readonly<ActiveState>,
  ): void;
  finishRound?(
    position: number,
    round: number,
    active: ActiveLoads,
    completed: boolean,
  ): void;
};

/**
 * @internal Visit the live map in load order. Consumers take snapshots only
 * where needed and keep their results private until the whole log validates.
 */
export function walkActiveLoads(
  events: readonly SessionEvent[],
  visitor: LoadVisitor,
): void {
  if (!Array.isArray(events)) invalid();
  const active = new Map<string, ActiveState>();
  const length = events.length;
  let round = 1;
  let roundStart = 0;

  for (let position = 0; position < length; position += 1) {
    const event = readEvent(events[position]);
    if (event.round !== round) invalid();
    if (event.type === "round-end") {
      visitor.finishRound?.(position, round, active, true);
      round += 1;
      roundStart = position + 1;
      continue;
    }

    const key = itemKey(event.item);
    const current = active.get(key);
    if (event.type === "load") {
      if (current) continue;
      visitor.beforeChange?.(position, round, active);
      active.set(key, {
        item: event.item,
        cause: event.cause,
        loadedAt: position,
        loadedRound: round,
        used: false,
      });
    } else if (event.type === "unload") {
      if (!current) continue;
      visitor.beforeChange?.(position, round, active);
      active.delete(key);
    } else {
      if (!current) invalid();
      if (current.used) continue;
      visitor.firstUse?.(position, round, active, current);
      current.used = true;
    }
  }

  if (roundStart < length) visitor.finishRound?.(length, round, active, false);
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
  const rounds: RoundOverlap[] = [];
  let openRound: RoundOverlap | null = null;
  let spans: RoundOverlapSpan[] = [];
  let spanStart = 0;

  function flushSpan(
    position: number,
    round: number,
    active: ActiveLoads,
    allowZeroLength = false,
  ): void {
    if (active.size > 0 && (position > spanStart || allowZeroLength)) {
      spans.push(
        Object.freeze({
          startPosition: spanStart,
          endPosition: position,
          active: Object.freeze(
            Array.from(active.values(), (entry) =>
              snapshotActiveItem(entry, round),
            ),
          ),
        }),
      );
    }
    spanStart = position;
  }

  walkActiveLoads(events, {
    beforeChange: flushSpan,
    finishRound(position, round, active, completed) {
      flushSpan(position, round, active, spans.length === 0);
      const result = Object.freeze({
        round,
        completed,
        spans: Object.freeze(spans),
      });
      if (completed) rounds.push(result);
      else openRound = result;
      spans = [];
      spanStart = position + 1;
    },
  });

  return Object.freeze({
    completedRounds: rounds.length,
    currentRound: rounds.length + 1,
    rounds: Object.freeze(rounds),
    openRound,
  });
}

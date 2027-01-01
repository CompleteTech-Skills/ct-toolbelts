import type { ItemRef, LoadCause, SessionEvent } from "./session-events.ts";

export type RoundItemTurnoverEntry = {
  readonly item: ItemRef;
  readonly lifetime: number;
  readonly cause: LoadCause;
  readonly loadedRound: number;
  readonly unloadedRound: number | null;
  readonly usedInSession: boolean;
  readonly repeatedLoadCount: number;
  readonly loadedAndRemovedInSameRound: boolean;
  readonly carriedFromPreviousRound: boolean;
  readonly carriedToNextRound: boolean;
};

export type RoundTurnoverCounts = {
  readonly arrived: number;
  readonly departed: number;
  readonly loadedAndRemoved: number;
  readonly carriedOut: number;
  readonly userLoads: number;
  readonly automaticLoads: number;
  readonly repeatedLoads: number;
  readonly firstUses: number;
};

export type RoundItemTurnover = {
  readonly round: number;
  readonly completed: boolean;
  readonly arrived: readonly RoundItemTurnoverEntry[];
  readonly departed: readonly RoundItemTurnoverEntry[];
  readonly loadedAndRemoved: readonly RoundItemTurnoverEntry[];
  readonly carriedOut: readonly RoundItemTurnoverEntry[];
  readonly counts: RoundTurnoverCounts;
};

export type RoundItemTurnoverSummary = {
  readonly completedRounds: number;
  readonly currentRound: number;
  readonly rounds: readonly RoundItemTurnover[];
  readonly unfinished: RoundItemTurnover | null;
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

type MutableLifetime = {
  item: ItemRef;
  lifetime: number;
  cause: LoadCause;
  loadedRound: number;
  unloadedRound: number | null;
  usedInSession: boolean;
  repeatedLoadCount: number;
};

type MutableRound = {
  round: number;
  arrived: MutableLifetime[];
  departed: MutableLifetime[];
  loadedAndRemoved: MutableLifetime[];
  userLoads: number;
  automaticLoads: number;
  repeatedLoads: number;
  firstUses: number;
};

function createRound(round: number): MutableRound {
  return {
    round,
    arrived: [],
    departed: [],
    loadedAndRemoved: [],
    userLoads: 0,
    automaticLoads: 0,
    repeatedLoads: 0,
    firstUses: 0,
  };
}

function snapshotEntry(
  entry: MutableLifetime,
  round: number,
  completed: boolean,
): RoundItemTurnoverEntry {
  const isOpen = entry.unloadedRound === null;
  return Object.freeze({
    item: entry.item,
    lifetime: entry.lifetime,
    cause: entry.cause,
    loadedRound: entry.loadedRound,
    unloadedRound: entry.unloadedRound,
    usedInSession: entry.usedInSession,
    repeatedLoadCount: entry.repeatedLoadCount,
    loadedAndRemovedInSameRound:
      entry.unloadedRound !== null && entry.unloadedRound === entry.loadedRound,
    carriedFromPreviousRound: entry.loadedRound < round,
    carriedToNextRound: completed && isOpen,
  });
}

function finalizeRound(
  state: MutableRound,
  active: Map<string, MutableLifetime>,
  completed: boolean,
): RoundItemTurnover {
  const arrived = Object.freeze(
    state.arrived.map((entry) => snapshotEntry(entry, state.round, completed)),
  );
  const departed = Object.freeze(
    state.departed.map((entry) => snapshotEntry(entry, state.round, completed)),
  );
  const loadedAndRemoved = Object.freeze(
    state.loadedAndRemoved.map((entry) =>
      snapshotEntry(entry, state.round, completed),
    ),
  );
  const carriedOut = Object.freeze(
    Array.from(active.values(), (entry) =>
      snapshotEntry(entry, state.round, completed),
    ),
  );
  const counts: RoundTurnoverCounts = Object.freeze({
    arrived: arrived.length,
    departed: departed.length,
    loadedAndRemoved: loadedAndRemoved.length,
    carriedOut: carriedOut.length,
    userLoads: state.userLoads,
    automaticLoads: state.automaticLoads,
    repeatedLoads: state.repeatedLoads,
    firstUses: state.firstUses,
  });
  return Object.freeze({
    round: state.round,
    completed,
    arrived,
    departed,
    loadedAndRemoved,
    carriedOut,
    counts,
  });
}

/**
 * Build a pure per-round account of item arrivals, departures, same-round
 * load-and-unload lifetimes, and carried items from validated SessionEvent
 * records in recorded order.
 *
 * Each unload ends the active lifetime for that item identity (`kind` + `id`).
 * A later load of the same identity, including an automatic reload within the
 * same round, starts a distinct lifetime with its own cause. Use events are
 * recorded once per item identity for the session, so usage is reported at
 * session scope rather than attributed to an individual lifetime. Any events
 * after the last `round-end` are reported separately in `unfinished`.
 */
export function summarizeRoundItemTurnover(
  events: readonly SessionEvent[],
): RoundItemTurnoverSummary {
  if (!Array.isArray(events)) invalid();

  const active = new Map<string, MutableLifetime>();
  const lifetimeCounts = new Map<string, number>();
  const usedItems = new Set<string>();
  const completedRoundsList: RoundItemTurnover[] = [];

  let nextRound = 1;
  let completedRounds = 0;
  let current: MutableRound | null = null;

  for (const raw of events) {
    const event = readEvent(raw);
    if (event.round !== nextRound) invalid();
    if (current === null) current = createRound(nextRound);

    if (event.type === "load") {
      if (event.cause === "user") current.userLoads += 1;
      else current.automaticLoads += 1;

      const key = itemKey(event.item);
      const existing = active.get(key);
      if (existing) {
        existing.repeatedLoadCount += 1;
        current.repeatedLoads += 1;
      } else {
        const lifetime = (lifetimeCounts.get(key) ?? 0) + 1;
        lifetimeCounts.set(key, lifetime);
        const entry: MutableLifetime = {
          item: event.item,
          lifetime,
          cause: event.cause,
          loadedRound: event.round,
          unloadedRound: null,
          usedInSession: usedItems.has(key),
          repeatedLoadCount: 0,
        };
        active.set(key, entry);
        current.arrived.push(entry);
      }
    } else if (event.type === "use") {
      const key = itemKey(event.item);
      const existing = active.get(key);
      if (!existing) invalid();
      if (!usedItems.has(key)) {
        usedItems.add(key);
        existing.usedInSession = true;
        current.firstUses += 1;
      }
    } else if (event.type === "unload") {
      const key = itemKey(event.item);
      const existing = active.get(key);
      if (existing) {
        existing.unloadedRound = event.round;
        active.delete(key);
        current.departed.push(existing);
        if (existing.loadedRound === event.round) {
          current.loadedAndRemoved.push(existing);
        }
      }
    } else {
      completedRoundsList.push(finalizeRound(current, active, true));
      completedRounds = event.round;
      nextRound = event.round + 1;
      current = null;
    }
  }

  const unfinished =
    current !== null ? finalizeRound(current, active, false) : null;

  return Object.freeze({
    completedRounds,
    currentRound: nextRound,
    rounds: Object.freeze(completedRoundsList),
    unfinished,
  });
}

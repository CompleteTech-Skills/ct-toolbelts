import type { ItemRef, LoadCause, SessionEvent } from "./session-events.ts";

export type LoadLifetimeOutcome =
  "used" | "unloaded-unused" | "open-used" | "open-unused";

export type UnusedLoadLifetime = {
  readonly item: ItemRef;
  readonly cause: LoadCause;
  readonly loadedRound: number;
  readonly loadedTime: string;
  readonly usedRound: number | null;
  readonly usedTime: string | null;
  readonly unloadedRound: number | null;
  readonly unloadedTime: string | null;
  readonly repeatedLoads: number;
  readonly priorUseRound: number | null;
  readonly outcome: LoadLifetimeOutcome;
};

export type UnusedLoadHistorySummary = {
  readonly completedRounds: number;
  readonly currentRound: number;
  readonly unfinishedRound: boolean;
  readonly lifetimes: readonly UnusedLoadLifetime[];
  readonly unusedUnloaded: readonly UnusedLoadLifetime[];
  readonly open: readonly UnusedLoadLifetime[];
  readonly openUnused: readonly UnusedLoadLifetime[];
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

/** Validate and copy one event. The caller checks its place in the history. */
export function readEvent(value: unknown): SessionEvent {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const source = value as Record<string, unknown>;
  const type = source.type;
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
    const cause = source.cause;
    if (cause !== "user" && cause !== "automatic") invalid();
    return Object.freeze({ type, item, cause, ...base });
  }
  return Object.freeze({ type: type as "use" | "unload", item, ...base });
}

type MutableLifetime = {
  item: ItemRef;
  cause: LoadCause;
  loadedRound: number;
  loadedTime: string;
  usedRound: number | null;
  usedTime: string | null;
  unloadedRound: number | null;
  unloadedTime: string | null;
  repeatedLoads: number;
  priorUseRound: number | null;
};

/**
 * Replay validated session events in append order and summarize every load
 * lifetime with its first recorded use or unload while keeping still-open
 * lifetimes separate from unloaded ones.
 *
 * Repeated loads while an item is already loaded follow the recorder's
 * set-based semantics: they stay in the existing active lifetime instead of
 * opening a second concurrent lifetime or overwriting the original load cause.
 */
export function summarizeUnusedLoadHistory(
  events: readonly SessionEvent[],
): UnusedLoadHistorySummary {
  if (!Array.isArray(events)) invalid();

  const active = new Map<string, MutableLifetime>();
  const everUsedRound = new Map<string, number>();
  const allLifetimes: MutableLifetime[] = [];
  let nextRound = 1;
  let completedRounds = 0;
  let lastType: SessionEvent["type"] | null = null;

  for (const raw of events) {
    const event = readEvent(raw);
    if (event.round !== nextRound) invalid();
    lastType = event.type;

    if (event.type === "load") {
      const key = itemKey(event.item);
      const existing = active.get(key);
      if (existing) {
        existing.repeatedLoads += 1;
      } else {
        const entry: MutableLifetime = {
          item: event.item,
          cause: event.cause,
          loadedRound: event.round,
          loadedTime: event.time,
          usedRound: null,
          usedTime: null,
          unloadedRound: null,
          unloadedTime: null,
          repeatedLoads: 0,
          priorUseRound: everUsedRound.get(key) ?? null,
        };
        active.set(key, entry);
        allLifetimes.push(entry);
      }
    } else if (event.type === "use") {
      const key = itemKey(event.item);
      const existing = active.get(key);
      if (!existing) invalid();
      if (existing.usedRound === null) {
        existing.usedRound = event.round;
        existing.usedTime = event.time;
      }
      if (!everUsedRound.has(key)) {
        everUsedRound.set(key, event.round);
      }
    } else if (event.type === "unload") {
      const key = itemKey(event.item);
      const existing = active.get(key);
      if (existing) {
        existing.unloadedRound = event.round;
        existing.unloadedTime = event.time;
        active.delete(key);
      }
    } else {
      completedRounds = event.round;
      nextRound = event.round + 1;
    }
  }

  const lifetimes: UnusedLoadLifetime[] = [];
  const unusedUnloaded: UnusedLoadLifetime[] = [];
  const open: UnusedLoadLifetime[] = [];
  const openUnused: UnusedLoadLifetime[] = [];

  for (const entry of allLifetimes) {
    const isOpen = entry.unloadedRound === null;
    const isUsed = entry.usedRound !== null;
    const outcome: LoadLifetimeOutcome = isOpen
      ? isUsed
        ? "open-used"
        : "open-unused"
      : isUsed
        ? "used"
        : "unloaded-unused";
    const frozen: UnusedLoadLifetime = Object.freeze({
      item: entry.item,
      cause: entry.cause,
      loadedRound: entry.loadedRound,
      loadedTime: entry.loadedTime,
      usedRound: entry.usedRound,
      usedTime: entry.usedTime,
      unloadedRound: entry.unloadedRound,
      unloadedTime: entry.unloadedTime,
      repeatedLoads: entry.repeatedLoads,
      priorUseRound: entry.priorUseRound,
      outcome,
    });
    lifetimes.push(frozen);
    if (outcome === "unloaded-unused") unusedUnloaded.push(frozen);
    if (isOpen) open.push(frozen);
    if (outcome === "open-unused") openUnused.push(frozen);
  }

  return Object.freeze({
    completedRounds,
    currentRound: nextRound,
    unfinishedRound: lastType !== null && lastType !== "round-end",
    lifetimes: Object.freeze(lifetimes),
    unusedUnloaded: Object.freeze(unusedUnloaded),
    open: Object.freeze(open),
    openUnused: Object.freeze(openUnused),
  });
}

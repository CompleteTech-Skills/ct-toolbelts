import type { ItemRef, LoadCause, SessionEvent } from "./session-events.ts";

export type LoadIntervalOutcome =
  | "removed-before-first-use"
  | "used-before-removal"
  | "still-loaded-unused"
  | "still-loaded-used";

export type IndividualItemKind = "skill" | "tool";

export type IndividualItemRef = {
  readonly kind: IndividualItemKind;
  readonly id: string;
};

export type LoadIntervalUseRecord = {
  readonly item: IndividualItemRef;
  readonly qualifiedId: string;
  readonly cause: LoadCause;
  readonly loadedRound: number;
  readonly loadedTime: string;
  readonly firstUsedRound: number | null;
  readonly firstUsedTime: string | null;
  readonly priorUseRound: number | null;
  readonly useCount: number;
  readonly removedRound: number | null;
  readonly removedTime: string | null;
  readonly repeatedLoads: number;
  readonly outcome: LoadIntervalOutcome;
};

export type CauseOutcomeTotals = {
  readonly removedBeforeFirstUse: number;
  readonly usedBeforeRemoval: number;
  readonly stillLoadedUnused: number;
  readonly stillLoadedUsed: number;
};

export type UseBeforeRemovalTotals = {
  readonly intervals: number;
  readonly removedBeforeFirstUse: number;
  readonly usedBeforeRemoval: number;
  readonly stillLoadedUnused: number;
  readonly stillLoadedUsed: number;
  readonly excludedBeltIntervals: number;
  readonly byCause: {
    readonly user: CauseOutcomeTotals;
    readonly automatic: CauseOutcomeTotals;
  };
};

export type UseBeforeRemovalReport = {
  readonly completedRounds: number;
  readonly currentRound: number;
  readonly intervals: readonly LoadIntervalUseRecord[];
  readonly removedBeforeFirstUse: readonly LoadIntervalUseRecord[];
  readonly usedBeforeRemoval: readonly LoadIntervalUseRecord[];
  readonly stillLoadedUnused: readonly LoadIntervalUseRecord[];
  readonly stillLoadedUsed: readonly LoadIntervalUseRecord[];
  readonly totals: UseBeforeRemovalTotals;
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

function qualifyItemId(item: IndividualItemRef): string {
  return `${item.kind}:${item.id}`;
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

type MutableInterval = {
  item: IndividualItemRef;
  cause: LoadCause;
  loadedRound: number;
  loadedTime: string;
  firstUsedRound: number | null;
  firstUsedTime: string | null;
  priorUseRound: number | null;
  useCount: number;
  removedRound: number | null;
  removedTime: string | null;
  repeatedLoads: number;
};

type MutableCauseTotals = {
  removedBeforeFirstUse: number;
  usedBeforeRemoval: number;
  stillLoadedUnused: number;
  stillLoadedUsed: number;
};

/**
 * Consume validated session events in order and report which individually
 * loaded items (skills and tools) were removed before first use.
 *
 * First use is recorded once per item in a session, matching the event store.
 * Later load intervals retain that prior use and are not counted as unused;
 * useCount counts only use events present in the interval. Completed unused
 * intervals are kept separate from items still loaded at the end. Load origin
 * ("user" or "automatic") is preserved and item IDs are qualified by kind.
 * Belt references are validated for state integrity but excluded from
 * individual item intervals and totals.
 */
export function summarizeUseBeforeRemoval(
  events: readonly SessionEvent[],
): UseBeforeRemovalReport {
  if (!Array.isArray(events)) invalid();

  const activeIndividual = new Map<string, MutableInterval>();
  const activeBelts = new Set<string>();
  const firstUseRoundByItem = new Map<string, number>();
  const allIntervals: MutableInterval[] = [];
  let excludedBeltIntervals = 0;
  let nextRound = 1;
  let completedRounds = 0;

  for (const raw of events) {
    const event = readEvent(raw);
    if (event.round !== nextRound) invalid();

    if (event.type === "load") {
      const key = itemKey(event.item);
      if (event.item.kind === "belt") {
        if (!activeBelts.has(key)) {
          activeBelts.add(key);
          excludedBeltIntervals += 1;
        }
      } else {
        const existing = activeIndividual.get(key);
        if (existing) {
          existing.repeatedLoads += 1;
        } else {
          const interval: MutableInterval = {
            item: Object.freeze({ kind: event.item.kind, id: event.item.id }),
            cause: event.cause,
            loadedRound: event.round,
            loadedTime: event.time,
            firstUsedRound: null,
            firstUsedTime: null,
            priorUseRound: firstUseRoundByItem.get(key) ?? null,
            useCount: 0,
            removedRound: null,
            removedTime: null,
            repeatedLoads: 0,
          };
          activeIndividual.set(key, interval);
          allIntervals.push(interval);
        }
      }
    } else if (event.type === "use") {
      const key = itemKey(event.item);
      if (event.item.kind === "belt") {
        if (!activeBelts.has(key)) invalid();
      } else {
        const existing = activeIndividual.get(key);
        if (!existing) invalid();
        if (existing.firstUsedRound === null) {
          existing.firstUsedRound = event.round;
          existing.firstUsedTime = event.time;
          if (!firstUseRoundByItem.has(key)) {
            firstUseRoundByItem.set(key, event.round);
          }
        }
        existing.useCount += 1;
      }
    } else if (event.type === "unload") {
      const key = itemKey(event.item);
      if (event.item.kind === "belt") {
        activeBelts.delete(key);
      } else {
        const existing = activeIndividual.get(key);
        if (existing) {
          existing.removedRound = event.round;
          existing.removedTime = event.time;
          activeIndividual.delete(key);
        }
      }
    } else {
      completedRounds = event.round;
      nextRound = event.round + 1;
    }
  }

  const intervals: LoadIntervalUseRecord[] = [];
  const removedBeforeFirstUse: LoadIntervalUseRecord[] = [];
  const usedBeforeRemoval: LoadIntervalUseRecord[] = [];
  const stillLoadedUnused: LoadIntervalUseRecord[] = [];
  const stillLoadedUsed: LoadIntervalUseRecord[] = [];
  const byCause: Record<LoadCause, MutableCauseTotals> = {
    user: {
      removedBeforeFirstUse: 0,
      usedBeforeRemoval: 0,
      stillLoadedUnused: 0,
      stillLoadedUsed: 0,
    },
    automatic: {
      removedBeforeFirstUse: 0,
      usedBeforeRemoval: 0,
      stillLoadedUnused: 0,
      stillLoadedUsed: 0,
    },
  };

  for (const entry of allIntervals) {
    const isRemoved = entry.removedRound !== null;
    const isUsed =
      entry.firstUsedRound !== null || entry.priorUseRound !== null;
    const outcome: LoadIntervalOutcome = isRemoved
      ? isUsed
        ? "used-before-removal"
        : "removed-before-first-use"
      : isUsed
        ? "still-loaded-used"
        : "still-loaded-unused";

    const frozen: LoadIntervalUseRecord = Object.freeze({
      item: entry.item,
      qualifiedId: qualifyItemId(entry.item),
      cause: entry.cause,
      loadedRound: entry.loadedRound,
      loadedTime: entry.loadedTime,
      firstUsedRound: entry.firstUsedRound,
      firstUsedTime: entry.firstUsedTime,
      priorUseRound: entry.priorUseRound,
      useCount: entry.useCount,
      removedRound: entry.removedRound,
      removedTime: entry.removedTime,
      repeatedLoads: entry.repeatedLoads,
      outcome,
    });

    intervals.push(frozen);
    if (outcome === "removed-before-first-use") {
      removedBeforeFirstUse.push(frozen);
      byCause[entry.cause].removedBeforeFirstUse += 1;
    } else if (outcome === "used-before-removal") {
      usedBeforeRemoval.push(frozen);
      byCause[entry.cause].usedBeforeRemoval += 1;
    } else if (outcome === "still-loaded-unused") {
      stillLoadedUnused.push(frozen);
      byCause[entry.cause].stillLoadedUnused += 1;
    } else {
      stillLoadedUsed.push(frozen);
      byCause[entry.cause].stillLoadedUsed += 1;
    }
  }

  return Object.freeze({
    completedRounds,
    currentRound: nextRound,
    intervals: Object.freeze(intervals),
    removedBeforeFirstUse: Object.freeze(removedBeforeFirstUse),
    usedBeforeRemoval: Object.freeze(usedBeforeRemoval),
    stillLoadedUnused: Object.freeze(stillLoadedUnused),
    stillLoadedUsed: Object.freeze(stillLoadedUsed),
    totals: Object.freeze({
      intervals: intervals.length,
      removedBeforeFirstUse: removedBeforeFirstUse.length,
      usedBeforeRemoval: usedBeforeRemoval.length,
      stillLoadedUnused: stillLoadedUnused.length,
      stillLoadedUsed: stillLoadedUsed.length,
      excludedBeltIntervals,
      byCause: Object.freeze({
        user: Object.freeze(byCause.user),
        automatic: Object.freeze(byCause.automatic),
      }),
    }),
  });
}

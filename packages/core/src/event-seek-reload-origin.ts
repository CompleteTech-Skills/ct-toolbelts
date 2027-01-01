import { createEventLogRoundSeek } from "./event-log-round-seek.ts";
import { summarizeReloadUseOrigin } from "./event-reload-use-origin.ts";
import { readEvent } from "./event-unused-load-history.ts";
import type { ItemRef, LoadCause, SessionEvent } from "./session-events.ts";
import type { ReloadUseOriginSummary } from "./event-reload-use-origin.ts";
import type { RoundSeekResult } from "./event-log-round-seek.ts";

export type PrecedingLoad = {
  readonly cause: LoadCause;
  readonly round: number;
};

export type RoundLoadOrigin = {
  readonly item: ItemRef;
  readonly cause: LoadCause;
  readonly precedingLoad: PrecedingLoad | null;
};

export type RoundUseOrigin = {
  readonly item: ItemRef;
  readonly cause: LoadCause;
  readonly loadedRound: number;
  readonly precedingLoad: PrecedingLoad | null;
};

export type RoundReloadOriginResult =
  | { readonly status: "missing" }
  | {
      readonly status: "unfinished" | "completed";
      readonly events: readonly SessionEvent[];
      readonly loads: readonly RoundLoadOrigin[];
      readonly uses: readonly RoundUseOrigin[];
      readonly reloadUseOrigin: ReloadUseOriginSummary;
    };

export type EventSeekReloadOrigin = {
  getRound(round: number): RoundReloadOriginResult;
  append(event: SessionEvent): void;
};

function itemKey(item: ItemRef): string {
  return `${item.kind}\0${item.id}`;
}

/**
 * Read one round with its reload origin, using only the session prefix through
 * that round. A load includes the immediately preceding lifetime's cause and
 * round for the same item, when one exists. Conversation content is never
 * part of session events or this projection.
 */
export function createEventSeekReloadOrigin(
  history: readonly SessionEvent[],
): EventSeekReloadOrigin {
  const prefix: SessionEvent[] = [];
  const seek = createEventLogRoundSeek([]);
  const completionOffsets = new Map<number, number>();
  const loaded = new Set<string>();
  let lastCompleted: {
    readonly round: number;
    readonly result: RoundReloadOriginResult;
  } | null = null;

  function append(raw: SessionEvent): void {
    const event = readEvent(raw);
    const currentRound = completionOffsets.size + 1;
    if (
      event.round !== currentRound ||
      (event.type === "use" && !loaded.has(itemKey(event.item)))
    ) {
      throw new TypeError("Invalid session event");
    }

    prefix.push(event);
    seek.append(event);
    if (event.type === "load") loaded.add(itemKey(event.item));
    else if (event.type === "unload") loaded.delete(itemKey(event.item));
    else if (event.type === "round-end")
      completionOffsets.set(event.round, prefix.length);
  }

  for (const event of history) append(event);

  return Object.freeze({
    getRound(round: number): RoundReloadOriginResult {
      if (lastCompleted !== null && lastCompleted.round === round) {
        return lastCompleted.result;
      }

      const result: RoundSeekResult = seek.getRound(round);
      if (result.status === "missing")
        return Object.freeze({ status: "missing" });

      const end =
        result.status === "completed"
          ? (completionOffsets.get(round) ?? prefix.length)
          : prefix.length;
      const sessionPrefix = prefix.slice(0, end);
      const active = new Map<string, RoundUseOrigin>();
      const previous = new Map<string, PrecedingLoad>();
      const loads: RoundLoadOrigin[] = [];
      const uses: RoundUseOrigin[] = [];
      for (const event of sessionPrefix) {
        if (event.type === "load") {
          const key = itemKey(event.item);
          if (event.round === round) {
            loads.push(
              Object.freeze({
                item: Object.freeze({ ...event.item }),
                cause: event.cause,
                precedingLoad: active.has(key)
                  ? null
                  : (previous.get(key) ?? null),
              }),
            );
          }
          if (!active.has(key)) {
            const prior = previous.get(key) ?? null;
            active.set(
              key,
              Object.freeze({
                item: Object.freeze({ ...event.item }),
                cause: event.cause,
                loadedRound: event.round,
                precedingLoad: prior,
              }),
            );
            previous.set(
              key,
              Object.freeze({ cause: event.cause, round: event.round }),
            );
          }
        } else if (event.type === "use") {
          const current = active.get(itemKey(event.item));
          if (event.round === round && current) uses.push(current);
        } else if (event.type === "unload") {
          active.delete(itemKey(event.item));
        }
      }

      const reloadUseOrigin = summarizeReloadUseOrigin(sessionPrefix);
      if (result.status === "completed") {
        const computed = Object.freeze({
          status: "completed" as const,
          events: result.events,
          loads: Object.freeze(loads),
          uses: Object.freeze(uses),
          reloadUseOrigin,
        });
        lastCompleted = { round, result: computed };
        return computed;
      }

      return Object.freeze({
        status: "unfinished",
        events: result.events,
        loads: Object.freeze(loads),
        uses: Object.freeze(uses),
        reloadUseOrigin,
      });
    },
    append,
  });
}

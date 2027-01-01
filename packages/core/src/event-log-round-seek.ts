import { copyRoundSeekEvent } from "./round-seek-event-copy.ts";
import type { SessionEvent } from "./session-events.ts";

export type RoundSeekResult =
  | { status: "missing" }
  | { status: "unfinished"; events: readonly SessionEvent[] }
  | { status: "completed"; events: readonly SessionEvent[] };

export type EventLogRoundSeek = {
  getRound(round: number): RoundSeekResult;
  append(event: SessionEvent): void;
};

/** Index a validated event history by its recorded round-end boundaries. */
export function createEventLogRoundSeek(
  history: readonly SessionEvent[],
): EventLogRoundSeek {
  const events: SessionEvent[] = [];
  const starts: number[] = [0];
  const ends: number[] = [];

  function add(event: SessionEvent) {
    const copy = copyRoundSeekEvent(event);
    events.push(copy);
    if (copy.type === "round-end") {
      ends.push(events.length);
      starts.push(events.length);
    }
  }

  for (const event of history) add(event);

  return {
    getRound(round) {
      if (!Number.isSafeInteger(round) || round < 1 || round > starts.length)
        return { status: "missing" };
      const start = starts[round - 1]!;
      const end = ends[round - 1];
      const slice =
        (end ?? events.length) < start
          ? []
          : events.slice(start, end ?? events.length).map(copyRoundSeekEvent);
      return end === undefined
        ? { status: "unfinished", events: Object.freeze(slice) }
        : { status: "completed", events: Object.freeze(slice) };
    },
    append(event) {
      add(event);
    },
  };
}

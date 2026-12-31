import type { SessionEvent } from "./session-events.ts";

export type EventConsumerRoundPosition = {
  /** Number of events at the start of the history that this consumer processed. */
  readonly eventCount: number;
};

export type EventConsumerRoundWatermarks = {
  /** Highest round whose recorded round-end is within every consumer position. */
  readonly lastRoundFullySeenByAll: number;
  readonly consumers: Readonly<
    Record<
      string,
      {
        /** Completed rounds after the shared watermark, in history order. */
        readonly remainingCompletedRounds: readonly number[];
        /** Consumed events in the currently open round, or null at a boundary. */
        readonly partialPosition: {
          readonly round: number;
          readonly eventCount: number;
        } | null;
      }
    >
  >;
};

/** Summarize independent read positions without changing the event log or cursors. */
export function getEventConsumerRoundWatermarks(o: {
  history: readonly SessionEvent[];
  positions: Readonly<Record<string, EventConsumerRoundPosition>>;
}): EventConsumerRoundWatermarks {
  let lastRoundFullySeenByAll = Number.POSITIVE_INFINITY;
  const summaries = new Map<
    string,
    {
      completed: number[];
      partialPosition: { round: number; eventCount: number } | null;
    }
  >();
  for (const [consumer, position] of Object.entries(o.positions)) {
    if (
      !position ||
      !Number.isSafeInteger(position.eventCount) ||
      position.eventCount < 0
    )
      throw new TypeError("Invalid event consumer position");
    const boundedCount = Math.min(position.eventCount, o.history.length);
    const completed: number[] = [];
    let lastBoundaryIndex = -1;
    let lastBoundaryRound = 0;
    for (let index = 0; index < boundedCount; index++) {
      const event = o.history[index]!;
      if (event.type === "round-end") {
        completed.push(event.round);
        lastBoundaryIndex = index;
        lastBoundaryRound = event.round;
      }
    }
    const partialEventCount = boundedCount - lastBoundaryIndex - 1;
    const partialPosition =
      partialEventCount > 0
        ? {
            round:
              lastBoundaryIndex < 0
                ? (o.history[0]?.round ?? 1)
                : lastBoundaryRound + 1,
            eventCount: partialEventCount,
          }
        : null;
    summaries.set(consumer, { completed, partialPosition });
    lastRoundFullySeenByAll = Math.min(
      lastRoundFullySeenByAll,
      completed.at(-1) ?? 0,
    );
  }
  if (summaries.size === 0) lastRoundFullySeenByAll = 0;

  const consumers: Record<
    string,
    {
      remainingCompletedRounds: readonly number[];
      partialPosition: { round: number; eventCount: number } | null;
    }
  > = {};
  for (const [consumer, position] of Object.entries(o.positions)) {
    const summary = summaries.get(consumer)!;
    const remainingCompletedRounds = summary.completed.filter(
      (round) => round > lastRoundFullySeenByAll,
    );
    consumers[consumer] = Object.freeze({
      remainingCompletedRounds: Object.freeze(remainingCompletedRounds),
      partialPosition:
        summary.partialPosition && Object.freeze(summary.partialPosition),
    });
  }
  return Object.freeze({
    lastRoundFullySeenByAll,
    consumers: Object.freeze(consumers),
  });
}

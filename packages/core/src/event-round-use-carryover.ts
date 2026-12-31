import { summarizeUnusedLoadHistory } from "./event-unused-load-history.ts";
import type { ItemRef, LoadCause, SessionEvent } from "./session-events.ts";

export type RoundUseCarryover = {
  readonly item: ItemRef;
  readonly cause: LoadCause;
  readonly loadedRound: number;
  readonly usedRound: number;
};

/**
 * List items whose first recorded use was in a completed round after their
 * active load lifetime began. Entries retain event order and contain no text.
 */
export function summarizeRoundUseCarryover(
  events: readonly SessionEvent[],
): readonly RoundUseCarryover[] {
  const history = summarizeUnusedLoadHistory(events);
  return Object.freeze(
    history.lifetimes
      .filter(
        (lifetime) =>
          lifetime.usedRound !== null &&
          lifetime.loadedRound < lifetime.usedRound &&
          lifetime.usedRound <= history.completedRounds,
      )
      .map((lifetime) =>
        Object.freeze({
          item: lifetime.item,
          cause: lifetime.cause,
          loadedRound: lifetime.loadedRound,
          usedRound: lifetime.usedRound!,
        }),
      ),
  );
}

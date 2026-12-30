import type { SessionEvent } from "./session-events.ts";
import {
  openStarCommandState,
  type StarCommandResult,
  type StarNoticeResult,
  type StarStateFile,
} from "./star-command-state.ts";
import type { StarState, ThanksTiming } from "./star-message.ts";

export type CommandReminderCount = {
  read(): Promise<StarState>;
  recordCommandBatch(
    events: readonly SessionEvent[],
  ): Promise<StarCommandResult>;
  recordStar(timing: ThanksTiming): Promise<StarNoticeResult>;
};

function copyCommandBatch(events: readonly SessionEvent[]): SessionEvent[] {
  if (!Array.isArray(events)) {
    throw new TypeError("Command event batch must be an array");
  }
  const batch: SessionEvent[] = [];
  for (const event of events) {
    if (
      !event ||
      typeof event !== "object" ||
      Array.isArray(event) ||
      typeof event.type !== "string"
    ) {
      throw new TypeError(
        "Each command event in a batch must be an event object with a string type",
      );
    }
    batch.push(event);
  }
  return batch;
}

/**
 * Connect one completed command's newly recorded session event batch to
 * openStarCommandState without replaying the event log on reopen.
 *
 * Callers must pass only the new events produced by a single completed command
 * so batch boundaries stay intact (for example, a mixed belt load produces
 * several records but counts as one use). The schedule result is returned to a
 * local UI caller only after persistence succeeds.
 */
export function openCommandReminderCount(
  file: StarStateFile,
): CommandReminderCount {
  const starState = openStarCommandState(file);

  return {
    read(): Promise<StarState> {
      return starState.read();
    },

    async recordCommandBatch(
      events: readonly SessionEvent[],
    ): Promise<StarCommandResult> {
      const batch = copyCommandBatch(events);
      const result = await starState.completeCommand(batch);
      return {
        state: { ...result.state },
        counted: result.counted,
        message: result.message,
      };
    },

    async recordStar(timing: ThanksTiming): Promise<StarNoticeResult> {
      const result = await starState.recordStar(timing);
      return {
        state: { ...result.state },
        message: result.message,
      };
    },
  };
}

/**
 * Record one completed command via a recorder callback and pass only its newly
 * recorded event batch to the reminder counter.
 */
export async function countRecordedCommand(
  counter: CommandReminderCount,
  recordCommand: () => Promise<readonly SessionEvent[]>,
): Promise<StarCommandResult> {
  if (!counter || typeof counter.recordCommandBatch !== "function") {
    throw new TypeError(
      "Command reminder counter must provide recordCommandBatch",
    );
  }
  if (typeof recordCommand !== "function") {
    throw new TypeError("recordCommand must be a function");
  }
  const batch = await recordCommand();
  return counter.recordCommandBatch(batch);
}

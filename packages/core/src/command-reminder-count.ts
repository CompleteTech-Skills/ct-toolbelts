import type { ItemRef, SessionEvent } from "./session-events.ts";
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

const itemKinds = ["skill", "tool", "belt"] as const;

function hasExactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
) {
  const keys = Object.keys(value);
  return (
    keys.length === expected.length &&
    expected.every((key) => keys.includes(key))
  );
}

function copyItem(value: unknown): ItemRef {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("Invalid session event item");
  }
  const item = value as Record<string, unknown>;
  if (
    !hasExactKeys(item, ["kind", "id"]) ||
    typeof item.kind !== "string" ||
    !itemKinds.includes(item.kind as (typeof itemKinds)[number]) ||
    typeof item.id !== "string" ||
    item.id.length === 0 ||
    item.id.length > 300 ||
    /[\s\u0000-\u001f\u007f-\u009f]/u.test(item.id)
  ) {
    throw new TypeError("Invalid session event item");
  }
  return { kind: item.kind as "skill" | "tool" | "belt", id: item.id };
}

function copyCommandEvent(value: unknown): SessionEvent | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("Invalid session event");
  }
  const event = value as Record<string, unknown>;
  if (typeof event.type !== "string") {
    throw new TypeError("Invalid session event");
  }

  const expected =
    event.type === "search" || event.type === "round-end"
      ? ["type", "time", "round"]
      : event.type === "load"
        ? ["type", "item", "cause", "time", "round"]
        : event.type === "use" || event.type === "unload"
          ? ["type", "item", "time", "round"]
          : [];
  if (!expected.length || !hasExactKeys(event, expected)) {
    throw new TypeError("Invalid session event");
  }
  if (
    typeof event.time !== "string" ||
    !Number.isFinite(Date.parse(event.time)) ||
    new Date(event.time).toISOString() !== event.time ||
    !Number.isSafeInteger(event.round) ||
    (event.round as number) < 1
  ) {
    throw new TypeError("Invalid session event");
  }

  if (event.type === "search") return null;

  const base = { time: event.time, round: event.round as number };
  if (event.type === "round-end") return { type: "round-end", ...base };
  const item = copyItem(event.item);
  if (event.type === "load") {
    if (event.cause !== "user" && event.cause !== "automatic") {
      throw new TypeError("Invalid session event");
    }
    return { type: "load", item, cause: event.cause, ...base };
  }
  return { type: event.type as "use" | "unload", item, ...base };
}

function copyCommandBatch(events: readonly SessionEvent[]): SessionEvent[] {
  if (!Array.isArray(events)) {
    throw new TypeError("Command event batch must be an array");
  }
  const batch: SessionEvent[] = [];
  for (const event of events) {
    const copied = copyCommandEvent(event);
    if (copied !== null) batch.push(copied);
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

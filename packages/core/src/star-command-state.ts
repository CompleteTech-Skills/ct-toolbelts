import type { SessionEvent } from "./session-events.ts";
import {
  countCommand,
  messageForUse,
  noticeStar,
  readStarState,
  writeStarState,
  type StarMessage,
  type StarState,
  type ThanksTiming,
} from "./star-message.ts";

export type StarStateFile = {
  read(): Promise<string | null>;
  replace(text: string): Promise<void>;
  withLock<T>(action: () => Promise<T>): Promise<T>;
};

export type StarCommandResult = {
  state: StarState;
  counted: boolean;
  message: StarMessage;
};

export type StarNoticeResult = {
  state: StarState;
  message: StarMessage;
};

export type StarCommandState = {
  read(): Promise<StarState>;
  completeCommand(events: readonly SessionEvent[]): Promise<StarCommandResult>;
  recordStar(timing: ThanksTiming): Promise<StarNoticeResult>;
  setDontAskAgain(): Promise<StarState>;
};

function assertLockedFile(file: unknown): asserts file is StarStateFile {
  if (!file || typeof file !== "object") {
    throw new TypeError("Star state file must be an object");
  }
  const candidate = file as Record<string, unknown>;
  if (
    typeof candidate.read !== "function" ||
    typeof candidate.replace !== "function" ||
    typeof candidate.withLock !== "function"
  ) {
    throw new TypeError(
      "Star state file must provide read, replace, and withLock functions",
    );
  }
}

const qualifyingLoadEvent: readonly SessionEvent[] = Object.freeze([
  Object.freeze({
    type: "load",
    item: Object.freeze({ kind: "belt", id: "command" }),
    cause: "user",
    time: "1970-01-01T00:00:00.000Z",
    round: 1,
  }),
]);
const noQualifyingEvents: readonly SessionEvent[] = Object.freeze([]);

function captureQualifyingEvents(
  events: readonly SessionEvent[],
): readonly SessionEvent[] {
  return events.some((event) => event.type === "load" && event.cause === "user")
    ? qualifyingLoadEvent
    : noQualifyingEvents;
}

export function openStarCommandState(file: StarStateFile): StarCommandState {
  assertLockedFile(file);

  return {
    read(): Promise<StarState> {
      return file.withLock(async () => readStarState(await file.read()));
    },

    async completeCommand(
      events: readonly SessionEvent[],
    ): Promise<StarCommandResult> {
      if (!Array.isArray(events)) {
        throw new TypeError("Command events must be an array");
      }
      const capturedEvents = captureQualifyingEvents(events);
      return file.withLock(async () => {
        const current = readStarState(await file.read());
        const step = countCommand(current, capturedEvents);
        if (!step.counted) {
          return { state: step.state, counted: false, message: null };
        }
        const evaluated = messageForUse(step.state);
        await file.replace(writeStarState(evaluated.state));
        return {
          state: evaluated.state,
          counted: true,
          message: evaluated.message,
        };
      });
    },

    async recordStar(timing: ThanksTiming): Promise<StarNoticeResult> {
      if (timing !== "straight-away" && timing !== "next-fifth-use") {
        throw new TypeError("Invalid thanks timing");
      }
      return file.withLock(async () => {
        const current = readStarState(await file.read());
        const currentText = writeStarState(current);
        const noticed = noticeStar(current, timing);
        const nextText = writeStarState(noticed.state);
        if (nextText !== currentText) {
          await file.replace(nextText);
        }
        return {
          state: noticed.state,
          message: noticed.message,
        };
      });
    },

    async setDontAskAgain(): Promise<StarState> {
      return file.withLock(async () => {
        const current = readStarState(await file.read());
        if (current.dontAskAgain) return current;
        const next = { ...current, dontAskAgain: true };
        await file.replace(writeStarState(next));
        return next;
      });
    },
  };
}

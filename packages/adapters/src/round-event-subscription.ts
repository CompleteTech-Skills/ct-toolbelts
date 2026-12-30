import type { AgentAdapter, RoundEnd } from "./adapter-contract.ts";
import type { SessionEvent } from "../../core/src/session-events.ts";

export type RoundEventLog = {
  record(event: { type: "round-end" }): Promise<SessionEvent | null>;
};

export type RoundEventSubscriptionOptions = {
  adapter: Pick<AgentAdapter, "rounds">;
  sessionId: string;
  events: RoundEventLog;
  onError?: (error: unknown) => void;
};

export type RoundEventSubscription =
  | {
      subscribed: true;
      dispose(): Promise<void>;
    }
  | {
      subscribed: false;
      reason: string;
      dispose(): Promise<void>;
    };

const controlCharacters = /[\u0000-\u001f\u007f-\u009f]/u;
const maxSessionIdLength = 300;

function isValidSessionId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= maxSessionIdLength &&
    !controlCharacters.test(value)
  );
}

export function subscribeRoundEvents(
  options: RoundEventSubscriptionOptions,
): RoundEventSubscription {
  const { adapter, sessionId, events, onError } = options;
  if (!isValidSessionId(sessionId)) {
    throw new TypeError("Session id must be a non-empty string");
  }
  if (!adapter.rounds.supported) {
    return {
      subscribed: false,
      reason: adapter.rounds.reason,
      async dispose() {},
    };
  }

  let disposed = false;
  let writeQueue: Promise<void> = Promise.resolve();
  let disposePromise: Promise<void> | null = null;
  const pendingErrors: unknown[] = [];

  const recordError = (error: unknown): void => {
    if (onError) {
      try {
        onError(error);
      } catch (handlerError) {
        pendingErrors.push(handlerError);
      }
      return;
    }
    pendingErrors.push(error);
  };

  const listener = (event: RoundEnd): void => {
    if (disposed) return;
    if (
      !event ||
      typeof event !== "object" ||
      !("sessionId" in event) ||
      event.sessionId !== sessionId
    ) {
      return;
    }
    const next = writeQueue.then(async () => {
      try {
        await events.record({ type: "round-end" });
      } catch (error) {
        recordError(error);
      }
    });
    writeQueue = next;
  };

  const unsubscribe = adapter.rounds.use(listener);
  if (typeof unsubscribe !== "function") {
    throw new TypeError("rounds must return an unsubscribe function");
  }

  const dispose = (): Promise<void> => {
    if (disposePromise) return disposePromise;
    disposed = true;
    let detachError: unknown;
    let hasDetachError = false;
    try {
      unsubscribe();
    } catch (error) {
      detachError = error;
      hasDetachError = true;
    }
    disposePromise = writeQueue.then(() => {
      const errors = hasDetachError
        ? [detachError, ...pendingErrors]
        : pendingErrors;
      if (errors.length === 1) throw errors[0];
      if (errors.length > 1) {
        throw new AggregateError(
          errors,
          "One or more round-end operations failed",
        );
      }
    });
    return disposePromise;
  };

  return {
    subscribed: true,
    dispose,
  };
}

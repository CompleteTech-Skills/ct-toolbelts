// Connects an already selected star reminder to the end of agent work.
// Callers must never pass this text to the agent or return it as a tool result.

import {
  personIsPresent,
  type AgentAdapter,
  type RoundEnd,
} from "../../adapters/src/adapter-contract.ts";
import type { ActionValues, PickerView } from "./picker-view.ts";
import {
  mayShowReminder,
  readReminderAnswer,
  starReminderView,
  type ReminderAnswer,
  type ReminderMessage,
} from "./star-reminder-view.ts";

export type ReminderIdleDeliveryOptions = {
  adapter: AgentAdapter;
  sessionId: string;
  getMessage: () => ReminderMessage | null | Promise<ReminderMessage | null>;
  isTurnedOff: () => boolean | Promise<boolean>;
  isAgentWorking?: () => boolean;
  /** A queued renderer may cancel before handing the reminder to the host. */
  show: (
    view: PickerView,
    message: ReminderMessage,
    cancelBeforeDisplay: () => void,
  ) => void | Promise<void>;
  onNotNow: (message: ReminderMessage) => void | Promise<void>;
  onNever: (message: ReminderMessage) => void | Promise<void>;
  onError?: (error: unknown) => void;
};

export type ReminderIdleDelivery =
  | {
      subscribed: true;
      markWorkStarted(): void;
      handleAnswer(values: ActionValues): Promise<ReminderAnswer | null>;
      dispose(): Promise<void>;
    }
  | {
      subscribed: false;
      reason: string;
      markWorkStarted(): void;
      handleAnswer(values: ActionValues): Promise<ReminderAnswer | null>;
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

function assertFunction(value: unknown, name: string): void {
  if (typeof value !== "function") {
    throw new TypeError(`${name} must be a function`);
  }
}

export function startReminderIdleDelivery(
  options: ReminderIdleDeliveryOptions,
): ReminderIdleDelivery {
  const {
    adapter,
    sessionId,
    getMessage,
    isTurnedOff,
    isAgentWorking,
    show,
    onNotNow,
    onNever,
    onError,
  } = options;

  if (!isValidSessionId(sessionId)) {
    throw new TypeError("Session id must be a non-empty string");
  }
  assertFunction(getMessage, "getMessage");
  assertFunction(isTurnedOff, "isTurnedOff");
  assertFunction(show, "show");
  assertFunction(onNotNow, "onNotNow");
  assertFunction(onNever, "onNever");
  if (isAgentWorking !== undefined) {
    assertFunction(isAgentWorking, "isAgentWorking");
  }
  if (onError !== undefined) {
    assertFunction(onError, "onError");
  }

  if (!adapter.rounds.supported) {
    return {
      subscribed: false,
      reason: adapter.rounds.reason,
      markWorkStarted() {},
      async handleAnswer() {
        return null;
      },
      async dispose() {},
    };
  }

  let disposed = false;
  let agentWorking = false;
  let generation = 0;
  let activeMessage: ReminderMessage | null = null;
  let disposePromise: Promise<void> | null = null;
  const shownIds = new Set<string>();
  const pendingIds = new Set<string>();
  const reserved = (id: string) => pendingIds.has(id) || shownIds.has(id);

  const reportError = (error: unknown): void => {
    if (!onError) return;
    try {
      onError(error);
    } catch {
      // Never let error reporting interrupt agent work.
    }
  };

  const canProceed = (roundGeneration: number): boolean => {
    if (disposed || agentWorking || roundGeneration !== generation) {
      return false;
    }
    if (!isAgentWorking) return true;
    try {
      return isAgentWorking() === false;
    } catch (error) {
      reportError(error);
      return false;
    }
  };

  const readOptOut = async (): Promise<boolean> => {
    try {
      return (await isTurnedOff()) !== false;
    } catch (error) {
      reportError(error);
      return true;
    }
  };

  const attemptDelivery = async (roundGeneration: number): Promise<void> => {
    try {
      if (!canProceed(roundGeneration)) return;

      const message = await getMessage();
      if (!canProceed(roundGeneration) || !message) return;
      if (reserved(message.id)) return;

      const initiallyTurnedOff = await readOptOut();
      if (initiallyTurnedOff || !canProceed(roundGeneration)) return;

      const present = await personIsPresent(adapter);
      if (!present || !canProceed(roundGeneration)) return;

      // Re-check opt-out after awaiting presence in case it changed while pending.
      const currentlyTurnedOff = await readOptOut();
      if (currentlyTurnedOff || !canProceed(roundGeneration)) return;
      if (reserved(message.id)) return;

      const allowed = mayShowReminder(message, {
        agentWorking: false,
        presence: "present",
        turnedOff: false,
      });
      if (!allowed) return;

      const view = starReminderView(message);
      const { id } = message;
      pendingIds.add(id);
      activeMessage = message;

      // A cancelled attempt can finish after another attempt reserves the same ID.
      let pending = true;
      const cancelBeforeDisplay = () => {
        if (!pending) return;
        pending = false;
        pendingIds.delete(id);
        if (activeMessage === message) activeMessage = null;
      };
      try {
        await show(view, message, cancelBeforeDisplay);
      } catch (error) {
        if (pending && activeMessage === message) activeMessage = null;
        throw error;
      } finally {
        if (pending) {
          pending = false;
          pendingIds.delete(id);
          shownIds.add(id);
        }
      }
    } catch (error) {
      reportError(error);
    }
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
    agentWorking = false;
    generation += 1;
    const roundGeneration = generation;
    void attemptDelivery(roundGeneration);
  };

  const unsubscribe = adapter.rounds.use(listener);
  if (typeof unsubscribe !== "function") {
    throw new TypeError("rounds must return an unsubscribe function");
  }

  const markWorkStarted = (): void => {
    if (disposed) return;
    agentWorking = true;
    generation += 1;
  };

  const handleAnswer = async (
    values: ActionValues,
  ): Promise<ReminderAnswer | null> => {
    if (disposed || !activeMessage) return null;
    const message = activeMessage;
    const answer = readReminderAnswer(values, message);
    if (!answer) return null;
    activeMessage = null;
    if (answer === "not-now") {
      await onNotNow(message);
    } else {
      await onNever(message);
    }
    return answer;
  };

  const dispose = (): Promise<void> => {
    if (disposePromise) return disposePromise;
    disposed = true;
    generation += 1;
    activeMessage = null;
    let detachError: unknown;
    let hasDetachError = false;
    try {
      unsubscribe();
    } catch (error) {
      detachError = error;
      hasDetachError = true;
    }
    disposePromise = hasDetachError
      ? Promise.reject(detachError)
      : Promise.resolve();
    return disposePromise;
  };

  return {
    subscribed: true,
    markWorkStarted,
    handleAnswer,
    dispose,
  };
}

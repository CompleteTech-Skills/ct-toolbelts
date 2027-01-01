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
  /** Interrupt a queued display and return its snapshot for a possible duplicate. */
  cancelQueuedDisplay?: () => ReminderMessage | undefined;
  /** A queued renderer may cancel before handing the reminder to the host. */
  show: (
    view: PickerView,
    message: ReminderMessage,
    cancelBeforeDisplay: () => void,
    recheck: () => Promise<boolean>,
  ) => void | Promise<void>;
  onNotNow: (message: ReminderMessage) => void | Promise<void>;
  onNever: (message: ReminderMessage) => void | Promise<void>;
  onError?: (error: unknown) => void;
};

export type ReminderIdleDelivery =
  | {
      subscribed: true;
      /** Call when presence or opt-out changes to invalidate in-flight reads. */
      invalidateEligibility(): void;
      markWorkStarted(): void;
      handleAnswer(values: ActionValues): Promise<ReminderAnswer | null>;
      dispose(): Promise<void>;
    }
  | {
      subscribed: false;
      reason: string;
      /** Call when presence or opt-out changes to invalidate in-flight reads. */
      invalidateEligibility(): void;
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
    cancelQueuedDisplay,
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
  if (cancelQueuedDisplay !== undefined) {
    assertFunction(cancelQueuedDisplay, "cancelQueuedDisplay");
  }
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
      invalidateEligibility() {},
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
  let interrupted: ReminderMessage | undefined;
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

  // Run the same checks again if a renderer had to wait for the terminal.
  const eligible = async (roundGeneration: number): Promise<boolean> => {
    const current = () => canProceed(roundGeneration);
    // Bracket presence with preference reads so an opt-out while checking
    // presence wins. A synchronous final read confirms the sample immediately.
    const sample = async (): Promise<boolean | "async"> => {
      if (!current() || (await isTurnedOff()) !== false) return false;
      if (!current() || !(await personIsPresent(adapter)) || !current())
        return false;
      const off = isTurnedOff();
      if (typeof off === "boolean") return !off;
      return (await off) === false && current() ? "async" : false;
    };

    // A slow preference read can outlive the presence observation. Take
    // one fresh sample, allowing both providers to finish. Changes during
    // either sample invalidate the round via invalidateEligibility().
    const initial = await sample();
    if (initial !== "async") return initial;
    return (await sample()) !== false;
  };

  const attemptDelivery = async (roundGeneration: number): Promise<void> => {
    try {
      // Invalidate the old mount before any await, even if this round ends
      // up ineligible. Overlapping duplicates share the first snapshot.
      interrupted = cancelQueuedDisplay?.() ?? interrupted;
      if (!canProceed(roundGeneration)) return;

      const candidate = await getMessage();
      if (!canProceed(roundGeneration) || !candidate) return;
      const message =
        interrupted && interrupted.id === candidate.id
          ? interrupted
          : candidate;
      if (reserved(message.id)) return;

      const recheck = () => eligible(roundGeneration);
      if (!(await recheck()) || !canProceed(roundGeneration)) return;
      if (reserved(message.id)) return;

      const allowed = mayShowReminder(message, {
        agentWorking: false,
        presence: "present",
        turnedOff: false,
      });
      if (!allowed) return;

      const view = starReminderView(message);
      const { id } = message;
      interrupted = undefined;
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
        await show(view, message, cancelBeforeDisplay, recheck);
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
    } finally {
      if (roundGeneration === generation) interrupted = undefined;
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

  const invalidateEligibility = (): void => {
    if (disposed) return;
    generation += 1;
    interrupted = undefined;
    cancelQueuedDisplay?.();
  };

  const markWorkStarted = (): void => {
    if (disposed) return;
    agentWorking = true;
    interrupted = undefined;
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
    interrupted = undefined;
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
    invalidateEligibility,
    markWorkStarted,
    handleAnswer,
    dispose,
  };
}

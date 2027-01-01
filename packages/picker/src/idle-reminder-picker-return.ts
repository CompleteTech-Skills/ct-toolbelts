// Composes startReminderIdleDelivery with a supplied picker view so dismissing
// an optional star reminder returns the person to their latest underlying work.
// Callers must never pass reminder text to the agent or return it as a tool result.

import type { AgentAdapter } from "../../adapters/src/adapter-contract.ts";
import type { ActionValues, PickerView, ViewNode } from "./picker-view.ts";
import { startReminderIdleDelivery } from "./reminder-idle-delivery.ts";
import type { ReminderAnswer, ReminderMessage } from "./star-reminder-view.ts";

export type IdleReminderViewChangeReason =
  "reminder-shown" | "reminder-dismissed" | "view-updated";

export type IdleReminderDismissal = {
  answer: ReminderAnswer;
  view: PickerView;
};

export type IdleReminderPickerReturnOptions = {
  adapter: AgentAdapter;
  sessionId: string;
  initialView: PickerView;
  getMessage: () => ReminderMessage | null | Promise<ReminderMessage | null>;
  isTurnedOff: () => boolean | Promise<boolean>;
  isAgentWorking?: () => boolean;
  onViewChange?: (
    view: PickerView,
    reason: IdleReminderViewChangeReason,
  ) => void | Promise<void>;
  onNotNow: (message: ReminderMessage) => void | Promise<void>;
  onNever: (message: ReminderMessage) => void | Promise<void>;
  onError?: (error: unknown) => void;
};

export type IdleReminderPickerReturn =
  | {
      subscribed: true;
      currentView(): PickerView;
      underlyingView(): PickerView;
      isReminderVisible(): boolean;
      updateView(view: PickerView): void;
      /** Call whenever presence or the opt-out preference changes. */
      invalidateEligibility(): void;
      markWorkStarted(): void;
      handleAnswer(values: ActionValues): Promise<IdleReminderDismissal | null>;
      dispose(): Promise<void>;
    }
  | {
      subscribed: false;
      reason: string;
      currentView(): PickerView;
      underlyingView(): PickerView;
      isReminderVisible(): boolean;
      updateView(view: PickerView): void;
      /** Call whenever presence or the opt-out preference changes. */
      invalidateEligibility(): void;
      markWorkStarted(): void;
      handleAnswer(values: ActionValues): Promise<IdleReminderDismissal | null>;
      dispose(): Promise<void>;
    };

function cloneViewNode(node: ViewNode): ViewNode {
  if (typeof node === "string") return node;
  return {
    tag: node.tag,
    attrs: { ...node.attrs },
    children: node.children.map(cloneViewNode),
  };
}

function clonePickerView(view: PickerView): PickerView {
  return {
    title: view.title,
    body: view.body.map(cloneViewNode),
    announcement: view.announcement,
  };
}

function assertPickerView(
  view: unknown,
  name: string,
): asserts view is PickerView {
  if (!view || typeof view !== "object") {
    throw new TypeError(`${name} must be a PickerView object`);
  }
  const candidate = view as Record<string, unknown>;
  if (typeof candidate.title !== "string") {
    throw new TypeError(`${name}.title must be a string`);
  }
  if (!Array.isArray(candidate.body)) {
    throw new TypeError(`${name}.body must be an array`);
  }
  if (
    candidate.announcement !== null &&
    typeof candidate.announcement !== "string"
  ) {
    throw new TypeError(`${name}.announcement must be a string or null`);
  }
}

export function startIdleReminderPickerReturn(
  options: IdleReminderPickerReturnOptions,
): IdleReminderPickerReturn {
  const {
    adapter,
    sessionId,
    initialView,
    getMessage,
    isTurnedOff,
    isAgentWorking,
    onViewChange,
    onNotNow,
    onNever,
    onError,
  } = options;

  assertPickerView(initialView, "initialView");
  if (onViewChange !== undefined && typeof onViewChange !== "function") {
    throw new TypeError("onViewChange must be a function");
  }
  if (typeof onNotNow !== "function") {
    throw new TypeError("onNotNow must be a function");
  }
  if (typeof onNever !== "function") {
    throw new TypeError("onNever must be a function");
  }
  if (onError !== undefined && typeof onError !== "function") {
    throw new TypeError("onError must be a function");
  }

  let disposed = false;
  let latestView = clonePickerView(initialView);
  let activeReminder: {
    view: PickerView;
    message: ReminderMessage;
    dismissed: boolean;
  } | null = null;

  const reportError = (error: unknown): void => {
    if (!onError) return;
    try {
      onError(error);
    } catch {
      // Never let error reporting interrupt picker state updates.
    }
  };

  const notifyViewChange = (
    view: PickerView,
    reason: IdleReminderViewChangeReason,
    propagateErrors: boolean,
  ): void | Promise<void> => {
    if (!onViewChange) return;
    if (propagateErrors) {
      return onViewChange(clonePickerView(view), reason);
    }
    try {
      const result = onViewChange(clonePickerView(view), reason);
      if (result && typeof result.then === "function") {
        void Promise.resolve(result).catch(reportError);
      }
    } catch (error) {
      reportError(error);
    }
  };

  const delivery = startReminderIdleDelivery({
    adapter,
    sessionId,
    getMessage,
    isTurnedOff,
    isAgentWorking,
    show(view, message) {
      if (disposed) return;
      const reminder = {
        view: clonePickerView(view),
        message,
        dismissed: false,
      };
      activeReminder = reminder;
      const clearIfCurrent = (): void => {
        if (activeReminder === reminder) {
          activeReminder = null;
        }
      };
      try {
        const result = notifyViewChange(reminder.view, "reminder-shown", true);
        if (result && typeof result.then === "function") {
          return Promise.resolve(result).catch((error: unknown) => {
            clearIfCurrent();
            throw error;
          });
        }
      } catch (error) {
        clearIfCurrent();
        throw error;
      }
    },
    async onNotNow(message) {
      if (activeReminder && activeReminder.message === message) {
        activeReminder.dismissed = true;
      }
      await onNotNow(message);
    },
    async onNever(message) {
      if (activeReminder && activeReminder.message === message) {
        activeReminder.dismissed = true;
      }
      await onNever(message);
    },
    onError,
  });

  const currentView = (): PickerView => {
    if (activeReminder) return clonePickerView(activeReminder.view);
    return clonePickerView(latestView);
  };

  const underlyingView = (): PickerView => clonePickerView(latestView);

  const isReminderVisible = (): boolean => activeReminder !== null;

  const updateView = (view: PickerView): void => {
    if (disposed) return;
    assertPickerView(view, "view");
    latestView = clonePickerView(view);
    if (!activeReminder) {
      void notifyViewChange(latestView, "view-updated", false);
    }
  };

  const markWorkStarted = (): void => {
    const reminder = activeReminder;
    if (reminder) {
      activeReminder = null;
      if (!disposed) {
        void notifyViewChange(latestView, "reminder-dismissed", false);
      }
    }
    delivery.markWorkStarted();
  };

  const handleAnswer = async (
    values: ActionValues,
  ): Promise<IdleReminderDismissal | null> => {
    if (disposed || !activeReminder) return null;
    const reminder = activeReminder;
    let answer: ReminderAnswer | null = null;
    try {
      answer = await delivery.handleAnswer(values);
    } finally {
      if (reminder.dismissed && activeReminder === reminder) {
        activeReminder = null;
        if (!disposed) {
          void notifyViewChange(latestView, "reminder-dismissed", false);
        }
      }
    }
    if (!answer) return null;
    return { answer, view: clonePickerView(latestView) };
  };

  const dispose = (): Promise<void> => {
    disposed = true;
    activeReminder = null;
    return delivery.dispose();
  };

  if (!delivery.subscribed) {
    return {
      subscribed: false,
      reason: delivery.reason,
      currentView,
      underlyingView,
      isReminderVisible,
      updateView,
      invalidateEligibility: delivery.invalidateEligibility,
      markWorkStarted,
      handleAnswer,
      dispose,
    };
  }

  return {
    subscribed: true,
    currentView,
    underlyingView,
    isReminderVisible,
    updateView,
    invalidateEligibility: delivery.invalidateEligibility,
    markWorkStarted,
    handleAnswer,
    dispose,
  };
}

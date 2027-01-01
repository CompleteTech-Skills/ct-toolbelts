/** Expose a gained-items dialog bridge through a picker page lifecycle. */

import type { RoundSavePrompt } from "./round-save-dialog.ts";
import type { PickerHandlers } from "./picker-server.ts";
import type { ReplaceIfUnchangedResult } from "../../core/src/belt-library.ts";
import type { BeltUpdateLibrary } from "../../core/src/belt-update-offer.ts";
import type { SaveAnswerResult } from "../../core/src/save-question.ts";
import {
  PICKER_SCRIPT,
  PICKER_STYLE,
  renderPage,
  renderUpdate,
  type ActionValues,
  type PickerUpdate,
  type PickerView,
} from "./picker-view.ts";
import {
  createGainedItemsDialogBridge,
  type GainedItemsDialogBridge,
  type GainedItemsDialogBridgeOptions,
  type GainedItemsOutcome,
} from "./gained-items-dialog-bridge.ts";
import { SAVE_QUESTION_ACTION } from "./save-belt-screen.ts";
import { UPDATE_BELT_ACTION } from "./update-belt-screen.ts";

export type UpdateOfferPageLifecycleOptions = Omit<
  GainedItemsDialogBridgeOptions,
  "show"
>;

export type UpdateOfferPageLifecycle = PickerHandlers & {
  prompt: RoundSavePrompt;
  presentUpdate(): Promise<GainedItemsOutcome>;
  handleAction(values: ActionValues): boolean;
  close(): void;
};

type LifecycleState =
  "idle" | "offer" | "submitting" | "prompt" | "complete" | "closed";

type PageOutcome =
  GainedItemsOutcome | Extract<SaveAnswerResult, { status: "saved" }>;

const terminalView = (message: string): PickerView => ({
  title: "Update belt",
  body: [{ tag: "p", attrs: { role: "status" }, children: [message] }],
  announcement: message,
});

function outcomeMessage(outcome: PageOutcome): string {
  if (outcome.status === "updated") {
    return `Belt "${outcome.name}" was updated to version ${outcome.version}.`;
  }
  if (outcome.status === "saved") {
    return "name" in outcome
      ? `Belt "${outcome.name}" was saved as version ${outcome.version}.`
      : "The belt was saved.";
  }
  if (outcome.status === "changed") {
    return "The original belt changed during review. Nothing was overwritten; request a fresh update offer before retrying.";
  }
  if (outcome.status === "name-taken") {
    return "That belt name is already taken.";
  }
  if (outcome.status === "invalid") {
    return "The belt could not be saved.";
  }
  return "Nothing was saved.";
}

function viewWithOutcome(
  view: PickerView,
  outcome: PageOutcome | null,
): PickerView {
  if (!outcome) return view;
  const message = outcomeMessage(outcome);
  const announcement = view.announcement
    ? `${message} ${view.announcement}`
    : message;
  return {
    title: view.title,
    body: [
      { tag: "p", attrs: { role: "status" }, children: [message] },
      ...view.body,
    ],
    announcement,
  };
}

/**
 * Connect `createGainedItemsDialogBridge` to the `PickerHandlers` page and
 * action contract. When the update offer ends, queued ordinary save questions
 * become visible on the page and late responses to the completed offer cannot
 * answer the next question.
 */
export function createUpdateOfferPageLifecycle(
  options: UpdateOfferPageLifecycleOptions,
): UpdateOfferPageLifecycle {
  if (!options || typeof options !== "object") {
    throw new TypeError("lifecycle options are required");
  }
  if (typeof options.savePrompt !== "function") {
    throw new TypeError("savePrompt must be a function");
  }

  let currentView: PickerView = terminalView("Waiting for an update offer.");
  let state: LifecycleState = "idle";
  let saveActionInFlight: Promise<PickerUpdate> | null = null;
  const waiters = new Set<() => void>();
  let lastOutcome: PageOutcome | null = null;
  let writing = false;
  let saveAnswer: ((values: ActionValues | null) => void) | null = null;
  let queuedPresentations = 0;
  let presentationShown = false;
  let presentationQueue: Promise<void> = Promise.resolve();

  // Page requests and a submitted question can be waiting for the same view.
  const waitForChange = () =>
    new Promise<void>((resolve) => waiters.add(resolve));
  const changed = (): void => {
    for (const notify of waiters) notify();
    waiters.clear();
  };

  const finishClose = (): void => {
    currentView = terminalView(
      lastOutcome?.status === "saved" || lastOutcome?.status === "updated"
        ? outcomeMessage(lastOutcome)
        : "Nothing was saved.",
    );
    changed();
  };

  const finishWrite = (): void => {
    writing = false;
    if (state === "closed") finishClose();
  };

  async function observeWrite<T extends ReplaceIfUnchangedResult>(
    status: "saved" | "updated",
    write: () => Promise<T>,
  ): Promise<T> {
    writing = true;
    try {
      const result = await write();
      if (result.status === "stored") {
        lastOutcome = {
          status,
          name: result.entry.name,
          version: result.entry.version,
        };
      } else if (result.status === "changed") {
        lastOutcome = { status: "changed" };
      } else if (result.status === "exists") {
        lastOutcome = { status: "name-taken" };
      } else {
        lastOutcome = { status: "invalid" };
      }
      return result;
    } finally {
      finishWrite();
    }
  }

  const observedLibrary: BeltUpdateLibrary = {
    get: (id) => options.library.get(id),
    put: (...args) => observeWrite("saved", () => options.library.put(...args)),
    replaceIfUnchanged: (...args) =>
      observeWrite("updated", () =>
        options.library.replaceIfUnchanged(...args),
      ),
  };

  const bridge: GainedItemsDialogBridge = createGainedItemsDialogBridge({
    offer: options.offer,
    belt: options.belt,
    library: observedLibrary,
    show(view) {
      if (state === "closed") return;
      if (!presentationShown) {
        presentationShown = true;
        lastOutcome = null;
        if (queuedPresentations > 0) queuedPresentations -= 1;
      }
      currentView = view;
      state = "offer";
      changed();
    },
    async savePrompt(view, question, eligibleItems, submit) {
      let message = "The save question could not be completed.";
      try {
        while (state !== "closed") {
          state = "prompt";
          currentView = viewWithOutcome(view, lastOutcome);
          lastOutcome = null;
          const answer = new Promise<ActionValues | null>((resolve) => {
            saveAnswer = resolve;
          });
          changed();
          const values = await Promise.race([
            options.savePrompt(view, question, eligibleItems),
            answer,
          ]);
          saveAnswer = null;
          if (state !== "prompt") return null;
          if (!values || !submit) {
            // Direct prompt callers receive raw input without a save result.
            message = values ? "Answer received." : "Nothing was saved.";
            return values;
          }

          writing = true;
          try {
            const { result, view: nextView } = await submit(values);
            if (result.status === "invalid" || result.status === "name-taken") {
              view = nextView;
              continue;
            }
            if (result.status === "saved") {
              lastOutcome = result;
              message = outcomeMessage(result);
            } else {
              message =
                result.status === "opt-out"
                  ? "Save questions are turned off for this project."
                  : "Nothing was saved.";
            }
            return values;
          } finally {
            finishWrite();
          }
        }
        return null;
      } finally {
        saveAnswer = null;
        if (state === "prompt") {
          state = "complete";
          currentView = terminalView(message);
          // Confirm a committed save without waiting for the next offer's read.
          if (lastOutcome?.status === "saved" || queuedPresentations === 0) {
            changed();
          }
        }
      }
    },
  });

  const finishUpdate = (outcome: GainedItemsOutcome | null): void => {
    if (state === "closed") return;
    lastOutcome = outcome;
    state = "complete";
    currentView = terminalView(
      outcome
        ? outcomeMessage(outcome)
        : "The update offer could not be completed.",
    );
    changed();
  };

  const presentUpdate = (): Promise<GainedItemsOutcome> => {
    queuedPresentations += 1;
    const presentation = presentationQueue.then(async () => {
      if (state === "closed") return { status: "not-saved" } as const;
      presentationShown = false;
      try {
        const outcome = await bridge.presentUpdate();
        finishUpdate(outcome);
        return outcome;
      } catch (error) {
        finishUpdate(null);
        throw error;
      } finally {
        if (!presentationShown && queuedPresentations > 0)
          queuedPresentations -= 1;
      }
    });
    presentationQueue = presentation.then(
      () => undefined,
      () => undefined,
    );
    return presentation;
  };

  const handleAction = (values: ActionValues): boolean => {
    if (state !== "offer" || !bridge.handleAction(values)) return false;
    // Retire the submitted form until the bridge shows a correction or finishes.
    state = "submitting";
    return true;
  };

  const offerResponse = async (): Promise<PickerUpdate> => {
    if (state === "submitting") await waitForChange();
    return renderUpdate(currentView);
  };

  const handlers: PickerHandlers = {
    async page() {
      if (
        state === "submitting" ||
        (queuedPresentations > 0 && (state === "idle" || state === "complete"))
      ) {
        await waitForChange();
      }
      return renderPage(currentView);
    },
    script: PICKER_SCRIPT,
    style: PICKER_STYLE,
    actions: {
      [SAVE_QUESTION_ACTION]: async (values) => {
        if (saveActionInFlight) return saveActionInFlight;
        if (state !== "prompt" || !saveAnswer) {
          return offerResponse();
        }

        const action = (async () => {
          const answer = saveAnswer;
          const changedPage = waitForChange();
          answer?.(values as ActionValues);
          await changedPage;
          return renderUpdate(currentView);
        })();
        saveActionInFlight = action;
        try {
          return await action;
        } finally {
          if (saveActionInFlight === action) saveActionInFlight = null;
        }
      },
      [UPDATE_BELT_ACTION]: (values) => {
        handleAction(values as ActionValues);
        return offerResponse();
      },
    },
  };

  return {
    ...handlers,
    prompt: bridge.prompt,
    presentUpdate,
    handleAction,
    close() {
      if (state === "closed") return;
      saveAnswer?.(null);
      state = "closed";
      bridge.close();
      // Closing cannot cancel a write already handed to the library.
      if (writing) currentView = terminalView("Saving the belt.");
      else finishClose();
    },
  };
}

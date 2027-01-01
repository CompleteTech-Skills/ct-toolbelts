/** Serialize gained-item update offers with ordinary round save questions. */

import type { Belt } from "../../core/src/belt-reader.ts";
import type {
  BeltUpdateLibrary,
  BeltUpdateOffer,
  BeltUpdateResult,
} from "../../core/src/belt-update-offer.ts";
import type { RoundSavePrompt } from "./round-save-dialog.ts";
import type { ActionValues, PickerView } from "./picker-view.ts";
import {
  originalMatchesReview,
  submitUpdateBelt,
  updateBeltFollowupView,
  updateBeltView,
} from "./update-belt-screen.ts";

export type GainedItemsDialogBridgeOptions = {
  offer: BeltUpdateOffer;
  belt: Belt;
  library: BeltUpdateLibrary;
  show: (view: PickerView) => void | Promise<void>;
  savePrompt: RoundSavePrompt;
};

export type GainedItemsOutcome =
  | { status: "updated" | "saved"; name: string; version: string }
  | { status: "not-saved" | "changed" | "name-taken" | "invalid" };

export type GainedItemsDialogBridge = {
  prompt: RoundSavePrompt;
  presentUpdate(): Promise<GainedItemsOutcome>;
  refreshOffer(): Promise<void>;
  handleAction(values: ActionValues): boolean;
  close(): void;
};

type PendingAction = {
  resolve(values: ActionValues | null): void;
  staleView(): PickerView;
  refresh?: Promise<void>;
};

/**
 * Give one picker response at a time to a gained-items offer or a normal
 * round save question. Round save requests wait until the update form ends.
 */
export function createGainedItemsDialogBridge(
  options: GainedItemsDialogBridgeOptions,
): GainedItemsDialogBridge {
  if (!options || typeof options !== "object") {
    throw new TypeError("bridge options are required");
  }
  if (typeof options.show !== "function") {
    throw new TypeError("show must be a function");
  }
  if (typeof options.savePrompt !== "function") {
    throw new TypeError("savePrompt must be a function");
  }

  let queue: Promise<void> = Promise.resolve();
  let pending: PendingAction | null = null;
  let cancelRead: (() => void) | null = null;
  let closed = false;
  // Each bridge owns one reviewed offer, including queued presentations.
  let requiresFreshOffer = false;

  // The queue runs one freshness check at a time. Closing or answering a
  // visible form can abandon a read. Writes must still report their outcomes.
  const library: BeltUpdateLibrary = {
    async get(id) {
      if (closed) return undefined;
      const cancelled = new Promise<undefined>((resolve) => {
        cancelRead = () => resolve(undefined);
      });
      try {
        return await Promise.race([options.library.get(id), cancelled]);
      } finally {
        cancelRead = null;
      }
    },
    put: (...args) => options.library.put(...args),
    replaceIfUnchanged: (...args) =>
      options.library.replaceIfUnchanged(...args),
  };

  function exclusive<T>(run: () => Promise<T>): Promise<T> {
    const result = queue.then(run, run);
    queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async function waitForAction(
    view: PickerView,
    staleView: () => PickerView,
  ): Promise<ActionValues | null> {
    if (closed || pending) return null;
    let resolveAction!: PendingAction["resolve"];
    const answer = new Promise<ActionValues | null>((resolve) => {
      resolveAction = resolve;
    });
    const current: PendingAction = {
      staleView,
      resolve(values) {
        if (pending !== current) return;
        pending = null;
        cancelRead?.();
        resolveAction(values);
      },
    };
    pending = current;
    try {
      await options.show(view);
    } catch {
      current.resolve(null);
    }
    return answer;
  }

  async function recheck(current: PendingAction): Promise<void> {
    const matches = await originalMatchesReview(options.offer, library);
    if (matches || pending !== current) return;
    requiresFreshOffer = true;
    await options.show(current.staleView());
  }

  return {
    async prompt(...args) {
      return exclusive(async () =>
        closed ? null : options.savePrompt(...args),
      );
    },
    // Return the queue's result directly so the page can record the outcome
    // before the next save prompt starts, even when no library write ran.
    presentUpdate() {
      return exclusive<GainedItemsOutcome>(async () => {
        if (closed) return { status: "not-saved" };
        if (!requiresFreshOffer) {
          requiresFreshOffer = !(await originalMatchesReview(
            options.offer,
            library,
          ));
          if (closed) return { status: "not-saved" };
        }
        let view = updateBeltView(options.offer, { requiresFreshOffer });
        let staleView = () =>
          updateBeltView(options.offer, { requiresFreshOffer: true });
        while (!closed) {
          const values = await waitForAction(view, staleView);
          if (closed || values === null) return { status: "not-saved" };
          const submitted = await submitUpdateBelt(
            options.offer,
            options.belt,
            values,
            library,
            { requiresFreshOffer, closeOnSave: true },
          );
          const result: BeltUpdateResult = submitted.result;
          requiresFreshOffer =
            submitted.requiresFreshOffer || result.status === "updated";
          if (result.status === "updated" || result.status === "saved") {
            return {
              status: result.status,
              name: result.entry.name,
              version: result.entry.version,
            };
          }
          if (result.status === "name-taken" || result.status === "invalid") {
            view = submitted.view;
            staleView = () =>
              updateBeltFollowupView(options.offer, values, result, true);
            continue;
          }
          return { status: result.status };
        }
        return { status: "not-saved" };
      });
    },
    async refreshOffer() {
      const current = pending;
      if (!current || requiresFreshOffer) return;
      // Concurrent reloads share the read for this form only.
      current.refresh ??= recheck(current).finally(() => {
        current.refresh = undefined;
      });
      return current.refresh;
    },
    handleAction(values) {
      if (!pending || !values || typeof values !== "object") return false;
      pending.resolve(values);
      return true;
    },
    close() {
      if (closed) return;
      closed = true;
      cancelRead?.();
      pending?.resolve(null);
    },
  };
}

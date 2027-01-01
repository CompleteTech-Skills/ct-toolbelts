/** Keep a round save question pending until its picker action is submitted. */

import type { RoundSavePrompt } from "./round-save-dialog.ts";
import type { ActionValues, PickerView } from "./picker-view.ts";

export type RoundSavePromptBridgeOptions = {
  show: (view: PickerView) => void | Promise<void>;
};

export type RoundSavePromptBridge = {
  prompt: RoundSavePrompt;
  handleAction(values: ActionValues): boolean;
  close(): void;
};

type PendingAnswer = {
  resolve(values: ActionValues | null): void;
};

/**
 * Adapt page presentation and action delivery to the promise based prompt
 * expected by `createRoundSaveDialog`. Each correction is shown as a new view
 * while the dialog keeps the coordinator's question pending.
 */
export function createRoundSavePromptBridge(
  options: RoundSavePromptBridgeOptions,
): RoundSavePromptBridge {
  if (!options || typeof options.show !== "function") {
    throw new TypeError("show must be a function");
  }

  let pending: PendingAnswer | null = null;
  let closed = false;

  const prompt: RoundSavePrompt = (view) => {
    if (closed || pending) return null;

    let resolveAnswer!: PendingAnswer["resolve"];
    const answer = new Promise<ActionValues | null>((resolve) => {
      resolveAnswer = resolve;
    });
    const current: PendingAnswer = {
      resolve(values) {
        if (pending !== current) return;
        pending = null;
        resolveAnswer(values);
      },
    };
    pending = current;

    try {
      const shown = options.show(view);
      void Promise.resolve(shown).catch(() => {
        current.resolve(null);
      });
    } catch {
      current.resolve(null);
    }
    return answer;
  };

  return {
    prompt,
    handleAction(values) {
      if (!pending || !values || typeof values !== "object") return false;
      pending.resolve(values);
      return true;
    },
    close() {
      if (closed) return;
      closed = true;
      pending?.resolve(null);
    },
  };
}

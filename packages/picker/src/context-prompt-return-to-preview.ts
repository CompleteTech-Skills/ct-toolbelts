import {
  createContextPromptFlow,
  type ContextPromptRequest,
  type ContextPromptState,
} from "./context-prompt-flow.ts";
import type { ContextSizeStore } from "../../core/src/context-size-setting.ts";
import type { ActionValues } from "./picker-view.ts";

export type SuspendedContextPreview = {
  selectedItemIds: readonly string[];
  state: ContextPromptState;
};

export type ContextPreviewCallback = (
  preview: SuspendedContextPreview,
) => Promise<void> | void;

export type ContextPromptReturnResult = {
  state: ContextPromptState;
  resumed: boolean;
};

export type ContextPromptReturnToPreview = {
  suspend(
    request: ContextPromptRequest,
    selectedItemIds: readonly string[],
    preview: ContextPreviewCallback,
  ): Promise<ContextPromptState>;
  edit(request?: ContextPromptRequest): Promise<ContextPromptState>;
  handle(
    values: ActionValues,
    activeRequest?: ContextPromptRequest,
  ): Promise<ContextPromptReturnResult | null>;
  cancel(activeRequest?: ContextPromptRequest): Promise<boolean>;
  resume(): Promise<boolean>;
};

function sameKey(
  left: ContextPromptRequest,
  right: ContextPromptRequest,
): boolean {
  return (
    left.key.agent === right.key.agent && left.key.model === right.key.model
  );
}

function copyRequest(request: ContextPromptRequest): ContextPromptRequest {
  return {
    ...request,
    key: { ...request.key },
    report: { ...request.report },
  };
}

export function createContextPromptReturnToPreview(
  store: ContextSizeStore,
): ContextPromptReturnToPreview {
  const flow = createContextPromptFlow(store);
  let request: ContextPromptRequest | undefined;
  let selectedItemIds: readonly string[] = [];
  let callback: ContextPreviewCallback | undefined;
  let state: ContextPromptState | undefined;

  function requireSuspended(): {
    request: ContextPromptRequest;
    callback: ContextPreviewCallback;
    state: ContextPromptState;
  } {
    if (
      request === undefined ||
      callback === undefined ||
      state === undefined
    ) {
      throw new Error("No load preview is suspended for a context prompt");
    }
    return { request, callback, state };
  }

  function updateRequest(next: ContextPromptRequest | undefined): boolean {
    const current = requireSuspended();
    if (next === undefined) return true;
    if (!sameKey(current.request, next)) {
      request = undefined;
      callback = undefined;
      state = undefined;
      selectedItemIds = [];
      return false;
    }
    request = copyRequest(next);
    return true;
  }

  async function refresh(
    next?: ContextPromptRequest,
  ): Promise<ContextPromptState> {
    if (!updateRequest(next)) {
      throw new Error(
        "The active agent or model changed while the context prompt was open",
      );
    }
    state = await flow.edit(request);
    return state;
  }

  async function resumeCurrent(): Promise<boolean> {
    const current = requireSuspended();
    await current.callback({
      selectedItemIds: [...selectedItemIds],
      state: current.state,
    });
    request = undefined;
    callback = undefined;
    state = undefined;
    selectedItemIds = [];
    return true;
  }

  return {
    async suspend(nextRequest, ids, nextCallback) {
      request = copyRequest(nextRequest);
      selectedItemIds = [...ids];
      callback = nextCallback;
      state = await flow.open(request);
      return state;
    },

    async edit(nextRequest) {
      return refresh(nextRequest);
    },

    async handle(values, activeRequest) {
      if (!updateRequest(activeRequest)) return null;
      const active = requireSuspended().request;
      await flow.edit(active, {
        preserveFirstAnswer: requireSuspended().state.saved.state === "unasked",
      });
      state = await flow.handle(values);
      // Invalid input and storage errors leave the question open and the load suspended.
      if (state.problem !== null) return { state, resumed: false };
      // Rebuild with the latest report, while retaining the just-saved setting.
      state = await flow.open(active);
      const completed = state;
      await resumeCurrent();
      return { state: completed, resumed: true };
    },

    async cancel(activeRequest) {
      if (!updateRequest(activeRequest)) return false;
      state = await flow.edit(request);
      return resumeCurrent();
    },

    async resume() {
      if (
        request === undefined ||
        callback === undefined ||
        state === undefined
      ) {
        return false;
      }
      requireSuspended();
      return resumeCurrent();
    },
  };
}

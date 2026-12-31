import {
  contextSizeAction,
  createContextPromptFlow,
  type ContextPromptFlow,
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

type Suspension = {
  request: ContextPromptRequest;
  selectedItemIds: readonly string[];
  callback: ContextPreviewCallback;
  flow: ContextPromptFlow;
  state?: ContextPromptState;
};

export function createContextPromptReturnToPreview(
  store: ContextSizeStore,
): ContextPromptReturnToPreview {
  // Even two selections for the same pair own distinct prompt flows.
  let suspended: Suspension | undefined;

  function updateRequest(next?: ContextPromptRequest): Suspension | null {
    if (!suspended?.state) {
      throw new Error("No load preview is suspended for a context prompt");
    }
    if (next !== undefined) {
      if (!sameKey(suspended.request, next)) {
        suspended = undefined;
        return null;
      }
      suspended.request = copyRequest(next);
    }
    return suspended;
  }

  async function resumeCurrent(current: Suspension): Promise<boolean> {
    if (current !== suspended || !current.state) return false;
    await current.callback({
      selectedItemIds: [...current.selectedItemIds],
      state: current.state,
    });
    // The callback can itself suspend another preview. A failed callback is retryable.
    if (current === suspended) suspended = undefined;
    return true;
  }

  return {
    async suspend(nextRequest, ids, callback) {
      const current: Suspension = {
        request: copyRequest(nextRequest),
        selectedItemIds: [...ids],
        callback,
        flow: createContextPromptFlow(store),
      };
      suspended = current;
      const state = await current.flow.open(current.request);
      if (current === suspended) current.state = state;
      return state;
    },

    async edit(nextRequest) {
      const current = updateRequest(nextRequest);
      if (!current) {
        throw new Error(
          "The active agent or model changed while the context prompt was open",
        );
      }
      const state = await current.flow.edit(current.request);
      if (current === suspended) current.state = state;
      return state;
    },

    async handle(values, activeRequest) {
      const current = updateRequest(activeRequest);
      if (!current) return null;
      const { flow, request } = current;
      // Only writes refresh settings. Cancel must use the editor already on screen.
      const action = contextSizeAction(values);
      if (action === "save-context-size" || action === "skip-context-size") {
        await flow.edit(request);
        if (current !== suspended) return null;
      }
      let state = await flow.handle(values, request);
      if (current !== suspended) return null;
      if (state.problem !== null) {
        if (state.view !== null) current.state = state;
        return { state, resumed: false };
      }
      current.state = state;
      if (!state.cancelled) {
        state = await flow.open(request);
        if (current !== suspended) return null;
        current.state = state;
      }
      return { state, resumed: await resumeCurrent(current) };
    },

    async cancel(activeRequest) {
      const current = updateRequest(activeRequest);
      if (!current) return false;
      current.state = current.flow.dismiss(current.request);
      return resumeCurrent(current);
    },

    async resume() {
      return suspended ? resumeCurrent(suspended) : false;
    },
  };
}

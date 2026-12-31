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
  busy: boolean;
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
    if (next !== undefined && !sameKey(suspended.request, next)) {
      suspended = undefined;
      return null;
    }
    if (suspended.busy) return null;
    if (next !== undefined) suspended.request = copyRequest(next);
    return suspended;
  }

  // Keep the displayed flow intact until the latest settings read wins.
  async function readEdit(current: Suspension) {
    const reading = { ...current };
    suspended = reading;
    const flow = createContextPromptFlow(store);
    const state = await flow.edit(reading.request);
    return { reading, flow, state };
  }

  async function resumeCurrent(current: Suspension): Promise<boolean> {
    if (current !== suspended || current.busy || !current.state) return false;
    // Retire all pending reads, even if the callback fails and is retried.
    const claimed = { ...current, busy: true };
    suspended = claimed;
    try {
      await current.callback({
        selectedItemIds: [...current.selectedItemIds],
        state: current.state,
      });
    } finally {
      claimed.busy = false;
    }
    // The callback can itself suspend another preview.
    if (claimed === suspended) suspended = undefined;
    return true;
  }

  return {
    async suspend(nextRequest, ids, callback) {
      const current: Suspension = {
        request: copyRequest(nextRequest),
        selectedItemIds: [...ids],
        callback,
        flow: createContextPromptFlow(store),
        busy: false,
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
          suspended?.busy
            ? "The context prompt is already being submitted"
            : "The active agent or model changed while the context prompt was open",
        );
      }
      const { reading, flow, state } = await readEdit(current);
      if (reading === suspended && !reading.busy) {
        reading.flow = flow;
        reading.state = state;
      }
      return state;
    },

    async handle(values, activeRequest) {
      let current = updateRequest(activeRequest);
      if (!current) return null;
      const { request } = current;
      // Only writes refresh settings. Cancel must use the editor already on screen.
      const action = contextSizeAction(values);
      if (action === "save-context-size" || action === "skip-context-size") {
        const { reading, flow } = await readEdit(current);
        if (reading !== suspended || reading.busy) return null;
        current = reading;
        current.flow = flow;
      }
      // Cancel can supersede a settings read, but the store cannot undo a write.
      current.busy = true;
      let state: ContextPromptState;
      try {
        state = await current.flow.handle(values, request);
        if (current !== suspended) return null;
        if (state.problem !== null) {
          if (state.view !== null) current.state = state;
          return { state, resumed: false };
        }
        current.state = state;
        if (!state.cancelled) {
          state = await current.flow.open(request);
          if (current !== suspended) return null;
          current.state = state;
        }
      } finally {
        current.busy = false;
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

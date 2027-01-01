import {
  createContextPromptFlow,
  type ContextPromptRequest,
  type ContextPromptState,
} from "./context-prompt-flow.ts";
import type {
  ContextKey,
  ContextSizeStore,
} from "../../core/src/context-size-setting.ts";
import type { ActionValues } from "./picker-view.ts";

export type ContextPreviewSkipAndEditResult = {
  state: ContextPromptState;
  resumed: boolean;
};

export type ContextPreviewSkipAndEdit = {
  suspend(
    request: ContextPromptRequest,
    selectedItemIds: readonly string[],
    preview: (value: {
      selectedItemIds: readonly string[];
      state: ContextPromptState;
    }) => Promise<void> | void,
  ): Promise<ContextPromptState>;
  edit(request?: ContextPromptRequest): Promise<ContextPromptState>;
  handle(
    values: ActionValues,
    latestRequest?: ContextPromptRequest,
  ): Promise<ContextPreviewSkipAndEditResult | null>;
  refresh(request: ContextPromptRequest): ContextPromptState;
};

type Preview = {
  key: ContextKey;
  request: ContextPromptRequest;
  selectedItemIds: readonly string[];
  callback: Parameters<ContextPreviewSkipAndEdit["suspend"]>[2];
  flow: ReturnType<typeof createContextPromptFlow>;
  state: ContextPromptState;
  promptOpen: boolean;
  busy: boolean;
};

function sameKey(left: ContextKey, right: ContextKey): boolean {
  return left.agent === right.agent && left.model === right.model;
}

export function createContextPreviewSkipAndEdit(
  store: ContextSizeStore,
): ContextPreviewSkipAndEdit {
  let preview: Preview | undefined;

  return {
    async suspend(request, selectedItemIds, callback) {
      const flow = createContextPromptFlow(store);
      const state = await flow.open(request);
      preview = {
        key: { ...request.key },
        request,
        selectedItemIds: [...selectedItemIds],
        callback,
        flow,
        state,
        promptOpen: state.shouldPrompt,
        busy: false,
      };
      return state;
    },

    async edit(request) {
      if (!preview) throw new Error("No context preview is available to edit");
      if (request && !sameKey(preview.key, request.key)) {
        return preview.flow.refresh(request);
      }
      if (preview.busy) throw new Error("The context preview is being resumed");
      const next = request ?? preview.request;
      const flow = createContextPromptFlow(store);
      const state = await flow.edit(next);
      if (preview && sameKey(preview.key, next.key)) {
        preview.request = next;
        preview.flow = flow;
        preview.state = state;
        preview.promptOpen = true;
      }
      return state;
    },

    refresh(request) {
      if (!preview)
        throw new Error("No context preview is available to refresh");
      if (!sameKey(preview.key, request.key))
        return preview.flow.refresh(request);
      preview.request = request;
      preview.state = preview.flow.refresh(request);
      return preview.state;
    },

    async handle(values, latestRequest) {
      if (!preview)
        throw new Error("No context preview is available to handle");
      const current = preview;
      if (latestRequest && !sameKey(current.key, latestRequest.key)) {
        return { state: current.flow.refresh(latestRequest), resumed: false };
      }
      if (!current.promptOpen || current.busy) {
        return { state: current.state, resumed: false };
      }
      const invalid = current.flow.validate(values);
      if (invalid) {
        current.state = invalid;
        return { state: invalid, resumed: false };
      }
      current.busy = true;
      try {
        const state = await current.flow.handle(
          values,
          latestRequest ?? current.request,
        );
        current.state = state;
        if (state.problem !== null) return { state, resumed: false };

        // Reopen only to read the applied answer. A skipped answer is closed
        // by the normal prompt flow, so it cannot trigger a second question.
        const request = latestRequest ?? current.request;
        current.request = request;
        current.state = await current.flow.open(request);
        current.promptOpen = false;
        await current.callback({
          selectedItemIds: [...current.selectedItemIds],
          state: current.state,
        });
        return { state: current.state, resumed: true };
      } finally {
        current.busy = false;
      }
    },
  };
}

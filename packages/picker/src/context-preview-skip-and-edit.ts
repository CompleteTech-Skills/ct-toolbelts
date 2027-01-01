import {
  copyContextPromptRequest,
  createContextPromptFlow,
  withContextReport,
  withContextUpdate,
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
  refresh(request: ContextPromptRequest): ContextPromptState | undefined;
};

type Preview = {
  key: ContextKey;
  request: ContextPromptRequest;
  selectedItemIds: readonly string[];
  callback: Parameters<ContextPreviewSkipAndEdit["suspend"]>[2];
  flow: ReturnType<typeof createContextPromptFlow>;
  state?: ContextPromptState;
  promptOpen: boolean;
  busy: boolean;
  callbackPending: boolean;
  pendingAnswer?: { action: string; tokens: readonly string[] | undefined };
  editGeneration: number;
};

function changeIds(change: NonNullable<ContextPromptRequest["change"]>) {
  return change.type === "unload"
    ? change.ids
    : change.items.map((item) => item.id);
}

function previewUpdate(current: Preview, latest: ContextPromptRequest) {
  const original = current.request.change;
  const next = latest.change;
  if (next) {
    const expected = new Set(
      original ? changeIds(original) : current.selectedItemIds,
    );
    const ids = changeIds(next);
    if (
      (original && original.type !== next.type) ||
      ids.length !== expected.size ||
      ids.some((id) => !expected.has(id))
    ) {
      return withContextReport(current.request, latest);
    }
  }
  return withContextUpdate(current.request, latest);
}

function sameKey(left: ContextKey, right: ContextKey): boolean {
  return left.agent === right.agent && left.model === right.model;
}

export function createContextPreviewSkipAndEdit(
  store: ContextSizeStore,
): ContextPreviewSkipAndEdit {
  let preview: Preview | undefined;

  return {
    async suspend(source, selectedItemIds, callback) {
      const request = copyContextPromptRequest(source);
      const flow = createContextPromptFlow(store);
      const current: Preview = {
        key: request.key,
        request,
        selectedItemIds: [...selectedItemIds],
        callback,
        flow,
        state: undefined,
        promptOpen: false,
        busy: false,
        callbackPending: false,
        editGeneration: 0,
      };
      preview = current;
      await flow.open(request);
      if (preview === current) {
        if (current.request !== request) await flow.open(current.request);
      }
      if (preview === current && current.flow === flow) {
        current.state = flow.refresh(current.request);
        current.promptOpen = current.state.shouldPrompt;
      }
      return current.state ?? flow.refresh(current.request);
    },

    async edit(request) {
      if (!preview) throw new Error("No context preview is available to edit");
      if (request && !sameKey(preview.key, request.key)) {
        return preview.flow.refresh(request);
      }
      if (preview.busy) throw new Error("The context preview is being resumed");
      const current = preview;
      const generation = ++current.editGeneration;
      const next = request ? previewUpdate(current, request) : current.request;
      current.request = next;
      const flow = createContextPromptFlow(store);
      await flow.edit(next);
      if (
        preview === current &&
        !current.busy &&
        current.editGeneration === generation
      ) {
        current.flow = flow;
        current.state = flow.refresh(current.request);
        current.promptOpen = true;
        current.callbackPending = false;
      }
      return preview === current
        ? current.state!
        : flow.refresh(current.request);
    },

    refresh(request) {
      if (!preview)
        throw new Error("No context preview is available to refresh");
      if (!preview.state) {
        if (sameKey(preview.key, request.key))
          preview.request = previewUpdate(preview, request);
        return undefined;
      }
      if (!sameKey(preview.key, request.key))
        return preview.flow.refresh(request);
      preview.request = previewUpdate(preview, request);
      preview.state = preview.flow.refresh(preview.request);
      return preview.state;
    },

    async handle(values, latestRequest) {
      if (!preview)
        throw new Error("No context preview is available to handle");
      const current = preview;
      if (latestRequest && !sameKey(current.key, latestRequest.key)) {
        return { state: current.flow.refresh(latestRequest), resumed: false };
      }
      if (latestRequest) {
        current.request = current.busy
          ? withContextReport(current.request, latestRequest)
          : previewUpdate(current, latestRequest);
        if (current.state)
          current.state = current.flow.refresh(current.request);
      }
      if (!current.state) return null;
      if (current.busy) return { state: current.state, resumed: false };
      if (current.callbackPending) {
        const single = (name: string) =>
          Object.hasOwn(values, name) &&
          Array.isArray(values[name]) &&
          values[name].length === 1
            ? values[name][0]
            : undefined;
        const action = single("action");
        const tokens = Array.isArray(values.tokens) ? values.tokens : undefined;
        const pending = current.pendingAnswer;
        const problem =
          action !== "save-context-size" &&
          action !== "skip-context-size" &&
          action !== "cancel-context-size"
            ? "Unknown context size action."
            : single("agent") !== current.key.agent ||
                single("model") !== current.key.model
              ? "The submitted agent and model do not match the context preview."
              : !pending ||
                  action !== pending.action ||
                  (tokens === undefined) !== (pending.tokens === undefined) ||
                  (tokens !== undefined &&
                    (tokens.length !== pending.tokens?.length ||
                      tokens.some((token, i) => token !== pending.tokens?.[i])))
                ? "The answer changed. Open the context size editor to submit it."
                : null;
        if (problem) {
          return { state: { ...current.state, problem }, resumed: false };
        }
        current.editGeneration += 1;
        current.busy = true;
        try {
          const state = current.state!;
          await current.callback({
            selectedItemIds: [...current.selectedItemIds],
            state,
          });
          if (preview !== current) return null;
          current.callbackPending = false;
          return { state, resumed: true };
        } finally {
          current.busy = false;
        }
      }
      if (!current.promptOpen || current.busy) {
        return { state: current.state!, resumed: false };
      }
      const invalid = current.flow.validate(values);
      if (invalid) {
        current.state = invalid;
        return { state: invalid, resumed: false };
      }
      const answer = {
        action: values.action[0],
        tokens: Array.isArray(values.tokens) ? [...values.tokens] : undefined,
      };
      current.editGeneration += 1;
      current.busy = true;
      try {
        const state = await current.flow.handle(values, current.request);
        if (preview !== current) return null;
        current.state = state;
        if (state.problem !== null) return { state, resumed: false };

        // Reopen only to read the applied answer. A skipped answer is closed
        // by the normal prompt flow, so it cannot trigger a second question.
        const request = current.request;
        if (!state.cancelled) {
          try {
            const opened = await current.flow.open(request);
            if (preview !== current) return null;
            current.state = current.flow.refresh(current.request);
            // Keep the opened state when no newer request arrived during the read.
            if (current.request === request) current.state = opened;
          } catch {
            // The answer is already written. Keep the state returned by
            // handle() so a transient read failure cannot strand the preview.
            current.state = current.flow.refresh(current.request);
          }
          if (preview !== current) return null;
        } else {
          current.state = state;
        }
        current.promptOpen = false;
        current.callbackPending = true;
        current.pendingAnswer = answer;
        await current.callback({
          selectedItemIds: [...current.selectedItemIds],
          state: current.state,
        });
        if (preview !== current) return null;
        current.callbackPending = false;
        return { state: current.state, resumed: true };
      } finally {
        current.busy = false;
      }
    },
  };
}

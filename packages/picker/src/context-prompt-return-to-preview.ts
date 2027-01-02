import {
  contextSizeAction,
  copyContextPromptRequest,
  createContextPromptFlow,
  withContextReport,
  withContextUpdate,
  type ContextPromptFlow,
  type ContextPromptRequest,
  type ContextPromptState,
} from "./context-prompt-flow.ts";
import type { ContextChange } from "../../core/src/available-context.ts";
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

function copyState(state: ContextPromptState): ContextPromptState {
  return structuredClone(state);
}

function copyForm(values: ActionValues): ActionValues {
  const form: Record<string, string[]> = {};
  for (const name of ["action", "agent", "model", "tokens", "editId"]) {
    if (Object.hasOwn(values, name) && Array.isArray(values[name])) {
      form[name] = [...values[name]];
    }
  }
  return form;
}

type Suspension = {
  request: ContextPromptRequest;
  selectedItemIds: readonly string[];
  callback: ContextPreviewCallback;
  flow: ContextPromptFlow;
  state?: ContextPromptState;
  reading: boolean;
  busy: boolean;
};

function changeIds(change: ContextChange) {
  return change.type === "unload"
    ? change.ids
    : change.items.map((item) => item.id);
}

// A new suspension owns a new selection. Until then, an edit or answer
// can refine the items in this selection (for example, their token counts).
function previewUpdate(
  current: Suspension,
  latest: ContextPromptRequest,
  values?: ActionValues,
) {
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
  return withContextUpdate(current.request, latest, values);
}

export function createContextPromptReturnToPreview(
  store: ContextSizeStore,
): ContextPromptReturnToPreview {
  // Even two selections for the same pair own distinct prompt flows.
  let suspended: Suspension | undefined;

  function refresh(current: Suspension, request: ContextPromptRequest) {
    current.request = request;
    current.state = copyState(current.flow.refresh(request));
  }

  function activeSuspension(
    next?: ContextPromptRequest,
    scope: "report" | "request" = "request",
  ): Suspension | null {
    if (!suspended?.state) {
      throw new Error("No load preview is suspended for a context prompt");
    }
    if (next !== undefined && !sameKey(suspended.request, next)) {
      suspended = undefined;
      return null;
    }
    // A refused or unverified action can update capacity, but the current
    // selection still owns the items being scored.
    if (next) {
      refresh(
        suspended,
        suspended.busy || scope === "report"
          ? withContextReport(suspended.request, next)
          : previewUpdate(suspended, next),
      );
    }
    return suspended.busy ? null : suspended;
  }

  // A matching report can arrive during any settings read or write.
  function recordState(
    current: Suspension,
    request: ContextPromptRequest,
    state: ContextPromptState,
  ) {
    current.state =
      request === current.request
        ? copyState(state)
        : copyState(current.flow.refresh(current.request));
    return copyState(current.state);
  }

  // Keep the displayed flow intact until the latest settings read wins.
  function beginRead(current: Suspension) {
    suspended = { ...current, reading: true };
    return suspended;
  }

  async function resumeCurrent(current: Suspension): Promise<boolean> {
    if (current !== suspended || current.busy || !current.state) return false;
    // Retire all pending reads, even if the callback fails and is retried.
    const claimed = { ...current, reading: false, busy: true };
    suspended = claimed;
    try {
      await current.callback({
        selectedItemIds: [...current.selectedItemIds],
        state: copyState(current.state),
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
        request: copyContextPromptRequest(nextRequest),
        selectedItemIds: [...ids],
        callback,
        flow: createContextPromptFlow(store),
        reading: false,
        busy: false,
      };
      suspended = current;
      const state = await current.flow.open(current.request);
      if (current === suspended) current.state = copyState(state);
      return copyState(state);
    },

    async edit(nextRequest) {
      const current = activeSuspension(nextRequest);
      if (!current) {
        throw new Error(
          suspended?.busy
            ? "The context prompt is already being submitted"
            : "The active agent or model changed while the context prompt was open",
        );
      }
      const editing = beginRead(current);
      const flow = createContextPromptFlow(store);
      const { request } = editing;
      try {
        const state = await flow.edit(request);
        if (editing === suspended && !editing.busy) {
          editing.flow = flow;
          return recordState(editing, request, state);
        }
        return copyState(state);
      } finally {
        editing.reading = false;
      }
    },

    async handle(submitted, activeRequest) {
      let current = activeSuspension(activeRequest, "report");
      if (!current) return null;
      // Rejected forms must not displace another submission or its draft.
      const values = copyForm(submitted);
      const problem = current.flow.validate(values, current.reading);
      if (problem) return { state: copyState(problem), resumed: false };
      let saved;
      const action = contextSizeAction(values);
      if (action === "save-context-size" || action === "skip-context-size") {
        if (activeRequest) {
          refresh(current, previewUpdate(current, activeRequest, values));
        }
        current = beginRead(current);
        try {
          saved = await store.get({ ...current.request.key });
        } finally {
          current.reading = false;
        }
        if (current !== suspended || current.busy) return null;
      }
      const { request } = current;
      // Cancel can supersede a settings read, but the store cannot undo a write.
      current.busy = true;
      let state: ContextPromptState;
      try {
        state = await current.flow.handle(values, request, saved);
        if (current !== suspended) return null;
        state = recordState(current, request, state);
        if (state.problem !== null) {
          return { state, resumed: false };
        }
        if (!state.cancelled) {
          const latest = current.request;
          state = await current.flow.open(latest);
          if (current !== suspended) return null;
          state = recordState(current, latest, state);
        }
      } finally {
        current.busy = false;
      }
      return { state, resumed: await resumeCurrent(current) };
    },

    async cancel(activeRequest) {
      const current = activeSuspension(activeRequest, "report");
      if (!current) return false;
      current.state = copyState(current.flow.dismiss(current.request));
      return resumeCurrent(current);
    },

    async resume() {
      return suspended ? resumeCurrent(suspended) : false;
    },
  };
}

/**
 * Connects offline source review actions to an injected local state store.
 * Re-reads the current SourceState before resolving the displayed action with
 * resolveSourceReviewAction, and persists only an accepted, still-current
 * proposal via the caller-supplied replacement function. Never enables
 * services, contacts remote sites, writes real settings, or changes policies.
 */

import {
  loadSources,
  type SourceNotice,
  type SourceState,
} from "../../connectors/src/source-list.ts";
import { type ActionValues, type PickerView } from "./picker-view.ts";
import {
  resolveSourceReviewAction,
  sourceReviewView,
  type SourceReviewChangeKind,
  type SourceReviewOptions,
  type SourceReviewRejectionReason,
} from "./source-review-actions.ts";

export type SourceReviewStore = {
  /** Re-read the current serialized SourceState, or undefined if none exists. */
  read(): Promise<string | undefined>;
  /** Replace the serialized SourceState with nextSerialized. */
  replace(nextSerialized: string): Promise<void>;
};

export type SaveSourceReviewActionInput = {
  values: ActionValues;
  /** The view that was displayed when the user submitted the action. */
  priorView: PickerView;
  /** Injected local state store for reading and replacing serialized SourceState. */
  store: SourceReviewStore;
  /** Optional explicit opt-ins (for example, LobeHub). */
  options?: SourceReviewOptions;
  /** Optional notices to include when rendering the updated view after save. */
  notices?: readonly SourceNotice[];
};

export type SaveSourceReviewActionResult =
  | {
      status: "saved";
      persisted: true;
      sourceId: string;
      revision: number;
      changeKind: SourceReviewChangeKind;
      state: SourceState;
      serialized: string;
      view: PickerView;
      message: string;
    }
  | {
      status: "left-pending";
      persisted: false;
      sourceId: string;
      revision: number;
      changeKind: SourceReviewChangeKind;
      state: SourceState;
      view: PickerView;
      message: string;
    }
  | {
      status: "cancelled";
      persisted: false;
      state: SourceState;
      view: PickerView;
      message: string;
    }
  | {
      status: "rejected";
      persisted: false;
      reason: SourceReviewRejectionReason;
      state: SourceState;
      view: PickerView;
      message: string;
    }
  | {
      status: "read-failed";
      persisted: false;
      state: null;
      view: PickerView;
      error: string;
      message: string;
    }
  | {
      status: "save-failed";
      persisted: false;
      sourceId: string;
      revision: number;
      changeKind: SourceReviewChangeKind;
      state: SourceState;
      view: PickerView;
      error: string;
      message: string;
    };

function formatError(err: unknown): string {
  if (err instanceof Error && err.message.length > 0) return err.message;
  return String(err);
}

/**
 * Re-read the current SourceState from the injected store, resolve the
 * submitted review action with resolveSourceReviewAction, and persist only an
 * accepted, still-current proposal via store.replace.
 */
export async function saveSourceReviewAction(
  input: SaveSourceReviewActionInput,
): Promise<SaveSourceReviewActionResult> {
  const { values, priorView, store, options } = input;

  let raw: string | undefined;
  try {
    raw = await store.read();
  } catch (err) {
    const error = formatError(err);
    return {
      status: "read-failed",
      persisted: false,
      state: null,
      view: priorView,
      error,
      message: `Could not read the current source state (${error}). The previous view is retained and nothing was saved.`,
    };
  }

  const loaded = await loadSources({
    readSaved: async () => raw,
    save: async () => {},
    lobehubOptIns: options?.optIns,
  });
  const currentState = loaded.state;

  const resolved = resolveSourceReviewAction(values, currentState, options);
  if (resolved.status === "cancelled") {
    return {
      status: "cancelled",
      persisted: false,
      state: currentState,
      view: priorView,
      message: resolved.message,
    };
  }

  if (resolved.status === "left-pending") {
    return {
      status: "left-pending",
      persisted: false,
      sourceId: resolved.sourceId,
      revision: resolved.revision,
      changeKind: resolved.changeKind,
      state: currentState,
      view: priorView,
      message: resolved.message,
    };
  }

  if (resolved.status === "rejected") {
    return {
      status: "rejected",
      persisted: false,
      reason: resolved.reason,
      state: currentState,
      view: priorView,
      message: resolved.message,
    };
  }

  const serialized = JSON.stringify(resolved.nextState);
  try {
    await store.replace(serialized);
  } catch (err) {
    const error = formatError(err);
    return {
      status: "save-failed",
      persisted: false,
      sourceId: resolved.sourceId,
      revision: resolved.revision,
      changeKind: resolved.changeKind,
      state: currentState,
      view: priorView,
      error,
      message: `Could not save acceptance for ${resolved.sourceId} (${error}). The previous view is retained and you can retry.`,
    };
  }

  const nextView = sourceReviewView({
    state: resolved.nextState,
    notices: input.notices ?? [],
    optIns: options?.optIns,
  });
  return {
    status: "saved",
    persisted: true,
    sourceId: resolved.sourceId,
    revision: resolved.revision,
    changeKind: resolved.changeKind,
    state: resolved.nextState,
    serialized,
    view: nextView,
    message: `Saved acceptance for ${resolved.sourceId} at revision ${resolved.revision}.`,
  };
}

/** Read-only detail inspection and return-to-list controller for pending waiting requests. */

import type { WaitingRequest } from "../../core/src/waiting-requests.ts";
import {
  CANCEL_PENDING_REQUESTS_ACTION,
  OPEN_PENDING_REQUEST_ACTION,
  RETRY_PENDING_REQUESTS_ACTION,
  createReopenedPendingNavigation,
  type AsyncWaitingRequestReader,
} from "./reopened-pending-navigation.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export {
  CANCEL_PENDING_REQUESTS_ACTION,
  OPEN_PENDING_REQUEST_ACTION,
  RETRY_PENDING_REQUESTS_ACTION,
};
export type { AsyncWaitingRequestReader };

export const BACK_TO_PENDING_REQUESTS_ACTION = "back-to-pending-requests";

export type PendingSelectionReturnResult =
  | {
      status: "list";
      view: PickerView;
    }
  | {
      status: "detail";
      request: WaitingRequest;
      view: PickerView;
    }
  | {
      status: "refreshed";
      reason: "invalid-selection" | "stale-or-missing";
      message: string;
      view: PickerView;
    }
  | {
      status: "cancelled";
      message: string;
      view: PickerView;
    }
  | {
      status: "unavailable";
      message: string;
      view: PickerView;
    };

export type PendingSelectionReturnController = {
  open(notice?: string | null): Promise<PendingSelectionReturnResult>;
  select(values: ActionValues): Promise<PendingSelectionReturnResult>;
  returnToList(notice?: string | null): Promise<PendingSelectionReturnResult>;
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function kindLabel(kind: WaitingRequest["kind"]): string {
  switch (kind) {
    case "approval":
      return "Approval";
    case "score":
      return "Score question";
    case "flagged":
      return "Flagged item";
  }
}

function isAction(values: ActionValues, expected: string): boolean {
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    return false;
  }
  if (!Object.hasOwn(values, "action")) return false;
  const action = values.action;
  return Array.isArray(action) && action.length === 1 && action[0] === expected;
}

/**
 * Render a read-only detail view for a single waiting request with a return
 * action back to the waiting list. Never provides answer or consent actions.
 */
export function pendingRequestDetailView(
  request: WaitingRequest,
  notice?: string | null,
): PickerView {
  const itemName = cleanText(request.itemName);
  const itemId = cleanText(request.itemId);
  const operation = cleanText(request.operation);
  const version = cleanText(request.version);
  const askedAt = cleanText(request.askedAt);
  const reason = cleanText(request.reason);
  const requestId = cleanText(request.id);
  const kind = kindLabel(request.kind);
  const cleanNotice =
    typeof notice === "string" && notice.trim().length > 0
      ? cleanText(notice.trim())
      : null;

  const body: ViewNode[] = [];
  if (cleanNotice !== null) {
    body.push(el("p", {}, cleanNotice));
  }

  body.push(
    el("h2", {}, `Pending request: ${itemName} (${version})`),
    el(
      "p",
      {},
      "Viewing these details is read-only. Returning to the list does not answer, approve, or refuse this request.",
    ),
    el(
      "dl",
      {},
      el("dt", {}, "Request type"),
      el("dd", {}, kind),
      el("dt", {}, "Item"),
      el("dd", {}, `${itemName} (${itemId})`),
      el("dt", {}, "Operation"),
      el("dd", {}, operation),
      el("dt", {}, "Version"),
      el("dd", {}, version),
      el("dt", {}, "Asked at"),
      el("dd", {}, askedAt),
      el("dt", {}, "Reason"),
      el("dd", {}, reason),
      el("dt", {}, "Request ID"),
      el("dd", {}, requestId),
      el("dt", {}, "Status"),
      el("dd", {}, cleanText(request.status)),
    ),
    actionForm(
      BACK_TO_PENDING_REQUESTS_ACTION,
      {},
      el("button", { type: "submit" }, "Back to pending requests"),
    ),
  );

  const summary = `Inspecting ${operation} request for ${itemName} ${version}. No answer recorded.`;
  return {
    title: "Pending request details",
    body,
    announcement: cleanNotice === null ? summary : `${cleanNotice} ${summary}`,
  };
}

/**
 * Create a read-only controller composing createReopenedPendingNavigation with
 * a single-request detail view and a fresh queue re-read when returning.
 */
export function createPendingSelectionReturn(
  queue: AsyncWaitingRequestReader,
): PendingSelectionReturnController {
  const navigation = createReopenedPendingNavigation(queue);

  async function openList(
    notice?: string | null,
  ): Promise<PendingSelectionReturnResult> {
    const result = await navigation.open(notice);
    if (result.status === "unavailable") {
      return result;
    }
    return {
      status: "list",
      view: result.view,
    };
  }

  return {
    open(notice?: string | null): Promise<PendingSelectionReturnResult> {
      return openList(notice);
    },

    returnToList(
      notice?: string | null,
    ): Promise<PendingSelectionReturnResult> {
      return openList(notice);
    },

    async select(values: ActionValues): Promise<PendingSelectionReturnResult> {
      if (isAction(values, BACK_TO_PENDING_REQUESTS_ACTION)) {
        return openList("Returned to pending requests without answering.");
      }

      const result = await navigation.select(values);
      if (result.status === "open") {
        return {
          status: "detail",
          request: result.request,
          view: pendingRequestDetailView(result.request),
        };
      }
      if (result.status === "ready") {
        return {
          status: "list",
          view: result.view,
        };
      }
      return result;
    },
  };
}

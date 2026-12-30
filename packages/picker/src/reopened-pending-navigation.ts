/** Read-only controller connecting async saved waiting requests to pending review helpers. */

import type { WaitingRequest } from "../../core/src/waiting-requests.ts";
import {
  OPEN_PENDING_REQUEST_ACTION,
  CANCEL_PENDING_REQUESTS_ACTION,
  pendingRequestReviewView,
  readPendingRequestSelection,
  type PendingRequestSelection,
  type WaitingRequestReader,
} from "./pending-request-review.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
} from "./picker-view.ts";

export { CANCEL_PENDING_REQUESTS_ACTION, OPEN_PENDING_REQUEST_ACTION };
export const RETRY_PENDING_REQUESTS_ACTION = "retry-pending-requests";

/** Read-only asynchronous source of saved waiting requests. This module never answers or modifies requests. */
export type AsyncWaitingRequestReader = {
  list(): Promise<readonly WaitingRequest[]>;
};

export type ReopenedPendingViewResult =
  | {
      status: "ready";
      view: PickerView;
    }
  | {
      status: "unavailable";
      message: string;
      view: PickerView;
    };

export type ReopenedPendingSelection =
  | PendingRequestSelection
  | {
      status: "ready";
      view: PickerView;
    }
  | {
      status: "unavailable";
      message: string;
      view: PickerView;
    };

export type ReopenedPendingNavigation = {
  open(notice?: string | null): Promise<ReopenedPendingViewResult>;
  select(values: ActionValues): Promise<ReopenedPendingSelection>;
};

const UNAVAILABLE_MESSAGE =
  "Saved pending requests are unavailable right now. This does not mean the queue is empty. Try again to reload the list.";

const REQUEST_KEYS = new Set([
  "kind",
  "itemId",
  "itemName",
  "version",
  "operation",
  "reason",
  "id",
  "askedAt",
  "status",
  "answeredAt",
]);

function isNonblank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isIsoTimestamp(value: unknown): value is string {
  if (!isNonblank(value)) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function cloneRequest(request: WaitingRequest): WaitingRequest {
  if (
    request === null ||
    typeof request !== "object" ||
    Array.isArray(request) ||
    (Object.getPrototypeOf(request) !== Object.prototype &&
      Object.getPrototypeOf(request) !== null)
  ) {
    throw new TypeError("Waiting request entry must be an object");
  }
  const keys = Object.keys(request);
  if (
    keys.length !== REQUEST_KEYS.size ||
    keys.some((key) => !REQUEST_KEYS.has(key))
  ) {
    throw new TypeError("Waiting request entry has invalid fields");
  }
  if (
    !["approval", "score", "flagged"].includes(request.kind) ||
    !["download", "load"].includes(request.operation) ||
    !isNonblank(request.itemId) ||
    !isNonblank(request.itemName) ||
    !isNonblank(request.version) ||
    !isNonblank(request.reason) ||
    !isNonblank(request.id) ||
    !isIsoTimestamp(request.askedAt) ||
    !["waiting", "approved", "refused"].includes(request.status) ||
    (request.answeredAt !== null && !isIsoTimestamp(request.answeredAt))
  ) {
    throw new TypeError("Waiting request entry is malformed");
  }
  return Object.freeze({
    kind: request.kind,
    itemId: request.itemId,
    itemName: request.itemName,
    version: request.version,
    operation: request.operation,
    reason: request.reason,
    id: request.id,
    askedAt: request.askedAt,
    status: request.status,
    answeredAt: request.answeredAt,
  });
}

async function readSnapshot(
  queue: AsyncWaitingRequestReader,
): Promise<readonly WaitingRequest[]> {
  const entries = await queue.list();
  if (!Array.isArray(entries)) {
    throw new TypeError("Waiting request list must be an array");
  }
  return Object.freeze(entries.map(cloneRequest));
}

function createSnapshotReader(
  snapshot: readonly WaitingRequest[],
): WaitingRequestReader {
  return {
    list(): readonly WaitingRequest[] {
      return snapshot;
    },
  };
}

function unavailableView(): PickerView {
  return {
    title: "Pending requests",
    body: [
      el("p", {}, UNAVAILABLE_MESSAGE),
      actionForm(
        RETRY_PENDING_REQUESTS_ACTION,
        {},
        el("button", { type: "submit" }, "Retry loading pending requests"),
      ),
    ],
    announcement: UNAVAILABLE_MESSAGE,
  };
}

function unavailableResult(): {
  status: "unavailable";
  message: string;
  view: PickerView;
} {
  return {
    status: "unavailable",
    message: UNAVAILABLE_MESSAGE,
    view: unavailableView(),
  };
}

function isRetryAction(values: ActionValues): boolean {
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    return false;
  }
  if (!Object.hasOwn(values, "action")) return false;
  const action = values.action;
  return (
    Array.isArray(action) &&
    action.length === 1 &&
    action[0] === RETRY_PENDING_REQUESTS_ACTION
  );
}

/**
 * Create a read-only navigation controller that reads a fresh immutable snapshot
 * from an async waiting-request source before each open or selection operation.
 */
export function createReopenedPendingNavigation(
  queue: AsyncWaitingRequestReader,
): ReopenedPendingNavigation {
  if (
    queue === null ||
    typeof queue !== "object" ||
    typeof queue.list !== "function"
  ) {
    throw new TypeError("queue.list must be a function");
  }

  return {
    async open(notice?: string | null): Promise<ReopenedPendingViewResult> {
      let snapshot: readonly WaitingRequest[];
      try {
        snapshot = await readSnapshot(queue);
      } catch {
        return unavailableResult();
      }
      return {
        status: "ready",
        view: pendingRequestReviewView(createSnapshotReader(snapshot), notice),
      };
    },

    async select(values: ActionValues): Promise<ReopenedPendingSelection> {
      let snapshot: readonly WaitingRequest[];
      try {
        snapshot = await readSnapshot(queue);
      } catch {
        return unavailableResult();
      }
      const reader = createSnapshotReader(snapshot);
      if (isRetryAction(values)) {
        return {
          status: "ready",
          view: pendingRequestReviewView(reader),
        };
      }
      return readPendingRequestSelection(values, reader);
    },
  };
}

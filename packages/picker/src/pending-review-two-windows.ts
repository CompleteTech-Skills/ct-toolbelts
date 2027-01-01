/** Coordinate two independently opened read-only pending-request views over one queue. */

import type { WaitingRequest } from "../../core/src/waiting-requests.ts";
import {
  listPendingRequests,
  pendingRequestReviewView,
  type WaitingRequestReader,
} from "./pending-request-review.ts";
import {
  BACK_TO_PENDING_REQUESTS_ACTION,
  CANCEL_PENDING_REQUESTS_ACTION,
  OPEN_PENDING_REQUEST_ACTION,
  RETRY_PENDING_REQUESTS_ACTION,
  createPendingSelectionReturn,
  pendingRequestDetailView,
  type AsyncWaitingRequestReader,
  type PendingSelectionReturnResult,
} from "./pending-selection-return.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export {
  BACK_TO_PENDING_REQUESTS_ACTION,
  CANCEL_PENDING_REQUESTS_ACTION,
  OPEN_PENDING_REQUEST_ACTION,
  RETRY_PENDING_REQUESTS_ACTION,
};
export type { AsyncWaitingRequestReader };

export const HANDOFF_PENDING_REVIEW_ACTION = "handoff-pending-review";

export type PendingWindowResult = PendingSelectionReturnResult & {
  readonly windowId: string;
};

export type PendingReviewHandoffResult =
  | {
      readonly status: "handoff-ready";
      readonly windowId: string;
      readonly request: WaitingRequest;
      readonly supersedingCandidates: readonly WaitingRequest[];
      readonly pendingCount: number;
      readonly view: PickerView;
    }
  | {
      readonly status: "already-handled";
      readonly windowId: string;
      readonly requestId: string;
      readonly currentStatus: "approved" | "refused";
      readonly request: WaitingRequest;
      readonly supersedingCandidates: readonly WaitingRequest[];
      readonly pendingCount: number;
      readonly message: string;
      readonly view: PickerView;
    }
  | {
      readonly status: "not-found";
      readonly windowId: string;
      readonly requestId: string;
      readonly reason: "missing";
      readonly supersedingCandidates: readonly WaitingRequest[];
      readonly pendingCount: number;
      readonly message: string;
      readonly view: PickerView;
    }
  | {
      readonly status: "identity-mismatch";
      readonly windowId: string;
      readonly requestId: string;
      readonly reason: "identity-mismatch";
      readonly currentStatus: WaitingRequest["status"];
      readonly request: WaitingRequest;
      readonly supersedingCandidates: readonly WaitingRequest[];
      readonly pendingCount: number;
      readonly message: string;
      readonly view: PickerView;
    }
  | {
      readonly status: "refreshed";
      readonly windowId: string;
      readonly reason: "invalid-selection";
      readonly message: string;
      readonly view: PickerView;
    }
  | {
      readonly status: "unavailable";
      readonly windowId: string;
      readonly message: string;
      readonly view: PickerView;
    };

export type PendingReviewWindow = {
  readonly windowId: string;
  open(notice?: string | null): Promise<PendingWindowResult>;
  select(values: ActionValues): Promise<PendingWindowResult>;
  returnToList(notice?: string | null): Promise<PendingWindowResult>;
  handoffToReview(values?: ActionValues): Promise<PendingReviewHandoffResult>;
  currentRequest(): WaitingRequest | null;
};

export type TwoWindowPendingReview = {
  window(windowId: string): PendingReviewWindow;
  openWindow(
    windowId: string,
    notice?: string | null,
  ): Promise<{
    readonly window: PendingReviewWindow;
    readonly result: PendingWindowResult;
  }>;
  listWindowIds(): readonly string[];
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

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function isNonblank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isIsoTimestamp(value: unknown): value is string {
  if (!isNonblank(value)) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function cloneRequest(request: WaitingRequest): WaitingRequest {
  if (!isPlainObject(request)) {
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

function sameRequestIdentity(
  expected: WaitingRequest,
  actual: WaitingRequest,
): boolean {
  return (
    expected.id === actual.id &&
    expected.kind === actual.kind &&
    expected.itemId === actual.itemId &&
    expected.version === actual.version &&
    expected.operation === actual.operation
  );
}

function findSameLabelWaiting(
  waiting: readonly WaitingRequest[],
  reference: WaitingRequest,
): readonly WaitingRequest[] {
  return Object.freeze(
    waiting.filter(
      (entry) =>
        entry.id !== reference.id &&
        (entry.itemId === reference.itemId ||
          entry.itemName === reference.itemName),
    ),
  );
}

function nonblankSingleValue(values: ActionValues, key: string): string | null {
  if (!Object.hasOwn(values, key)) return null;
  const entry = values[key];
  if (!Array.isArray(entry) || entry.length !== 1) return null;
  const value = entry[0];
  if (typeof value !== "string" || value.trim().length === 0) return null;
  return value;
}

function isAction(values: ActionValues, expected: string): boolean {
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    return false;
  }
  if (!Object.hasOwn(values, "action")) return false;
  const action = values.action;
  return Array.isArray(action) && action.length === 1 && action[0] === expected;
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

async function readFreshSnapshot(
  queue: AsyncWaitingRequestReader,
): Promise<
  | { readonly ok: true; readonly entries: readonly WaitingRequest[] }
  | { readonly ok: false }
> {
  try {
    const entries = await queue.list();
    if (!Array.isArray(entries)) {
      return { ok: false };
    }
    return {
      ok: true,
      entries: Object.freeze(entries.map(cloneRequest)),
    };
  } catch {
    return { ok: false };
  }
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

function detailWithHandoffView(
  request: WaitingRequest,
  notice?: string | null,
): PickerView {
  const base = pendingRequestDetailView(request, notice);
  const body: ViewNode[] = [
    ...base.body,
    actionForm(
      HANDOFF_PENDING_REVIEW_ACTION,
      { requestId: request.id },
      el("button", { type: "submit" }, "Recheck status and open review"),
    ),
  ];
  return {
    title: base.title,
    body,
    announcement: base.announcement,
  };
}

function renderStatusListView(
  reader: WaitingRequestReader,
  message: string,
  extraNodes: readonly ViewNode[],
): PickerView {
  const listView = pendingRequestReviewView(reader, message);
  const body: ViewNode[] = [...extraNodes, ...listView.body];
  return {
    title: listView.title,
    body,
    announcement: listView.announcement,
  };
}

function supersedingNoticeNodes(
  supersedingCandidates: readonly WaitingRequest[],
): ViewNode[] {
  if (supersedingCandidates.length === 0) return [];
  const summary =
    supersedingCandidates.length === 1
      ? `A separate waiting request for the same item or label is listed below (${cleanText(supersedingCandidates[0]!.version)}, ID ${cleanText(supersedingCandidates[0]!.id)}). It was not substituted for the original request.`
      : `${supersedingCandidates.length} separate waiting requests for the same item or label are listed below. None was substituted for the original request.`;
  return [el("p", {}, summary)];
}

/**
 * Create a read-only coordinator for two (or more) independently opened
 * waiting-request windows sharing one injected async queue reader.
 *
 * Opening, inspecting, returning, or handing off to review never answers,
 * approves, refuses, or modifies any request in the queue.
 */
export function createTwoWindowPendingReview(
  queue: AsyncWaitingRequestReader,
): TwoWindowPendingReview {
  if (
    queue === null ||
    typeof queue !== "object" ||
    typeof queue.list !== "function"
  ) {
    throw new TypeError("queue.list must be a function");
  }

  const windows = new Map<string, PendingReviewWindow>();

  function getOrCreateWindow(windowId: string): PendingReviewWindow {
    if (!isNonblank(windowId)) {
      throw new TypeError("windowId must be a non-blank string");
    }
    const existing = windows.get(windowId);
    if (existing) {
      return existing;
    }

    const controller = createPendingSelectionReturn(queue);
    let selectedRequest: WaitingRequest | null = null;
    let operationSeq = 0;

    function attachWindowId(
      result: PendingSelectionReturnResult,
    ): PendingWindowResult {
      if (result.status === "detail") {
        return {
          ...result,
          windowId,
          view: detailWithHandoffView(result.request),
        };
      }
      return {
        ...result,
        windowId,
      };
    }

    async function handoffToReview(
      values?: ActionValues,
    ): Promise<PendingReviewHandoffResult> {
      const seq = ++operationSeq;
      let targetId: string | null = null;

      if (values !== undefined) {
        if (
          values === null ||
          typeof values !== "object" ||
          Array.isArray(values)
        ) {
          const snapshot = await readFreshSnapshot(queue);
          if (!snapshot.ok) {
            return {
              status: "unavailable",
              windowId,
              message: UNAVAILABLE_MESSAGE,
              view: unavailableView(),
            };
          }
          const message =
            "Choose one unanswered request to hand off to review. The list has been refreshed.";
          return {
            status: "refreshed",
            windowId,
            reason: "invalid-selection",
            message,
            view: pendingRequestReviewView(
              createSnapshotReader(snapshot.entries),
              message,
            ),
          };
        }
        if (Object.hasOwn(values, "action")) {
          const action = nonblankSingleValue(values, "action");
          if (
            action !== HANDOFF_PENDING_REVIEW_ACTION &&
            action !== OPEN_PENDING_REQUEST_ACTION
          ) {
            const snapshot = await readFreshSnapshot(queue);
            if (!snapshot.ok) {
              return {
                status: "unavailable",
                windowId,
                message: UNAVAILABLE_MESSAGE,
                view: unavailableView(),
              };
            }
            const message =
              "The selected action is not valid for review handoff. The list has been refreshed.";
            return {
              status: "refreshed",
              windowId,
              reason: "invalid-selection",
              message,
              view: pendingRequestReviewView(
                createSnapshotReader(snapshot.entries),
                message,
              ),
            };
          }
        }
        targetId = nonblankSingleValue(values, "requestId");
        if (targetId === null) {
          const snapshot = await readFreshSnapshot(queue);
          if (!snapshot.ok) {
            return {
              status: "unavailable",
              windowId,
              message: UNAVAILABLE_MESSAGE,
              view: unavailableView(),
            };
          }
          const message =
            "Choose one unanswered request to hand off to review. The list has been refreshed.";
          return {
            status: "refreshed",
            windowId,
            reason: "invalid-selection",
            message,
            view: pendingRequestReviewView(
              createSnapshotReader(snapshot.entries),
              message,
            ),
          };
        }
      } else if (selectedRequest !== null) {
        targetId = selectedRequest.id;
      } else {
        const snapshot = await readFreshSnapshot(queue);
        if (!snapshot.ok) {
          return {
            status: "unavailable",
            windowId,
            message: UNAVAILABLE_MESSAGE,
            view: unavailableView(),
          };
        }
        const message =
          "No request is selected in this window. Choose one unanswered request from the refreshed list.";
        return {
          status: "refreshed",
          windowId,
          reason: "invalid-selection",
          message,
          view: pendingRequestReviewView(
            createSnapshotReader(snapshot.entries),
            message,
          ),
        };
      }

      const expected =
        selectedRequest !== null && selectedRequest.id === targetId
          ? selectedRequest
          : null;

      const snapshot = await readFreshSnapshot(queue);
      if (!snapshot.ok) {
        return {
          status: "unavailable",
          windowId,
          message: UNAVAILABLE_MESSAGE,
          view: unavailableView(),
        };
      }

      const reader = createSnapshotReader(snapshot.entries);
      const waiting = listPendingRequests(reader);
      const match = snapshot.entries.find((entry) => entry.id === targetId);

      if (!match) {
        if (seq === operationSeq && expected !== null) {
          selectedRequest = null;
        }
        const supersedingCandidates =
          expected !== null ? findSameLabelWaiting(waiting, expected) : [];
        const message =
          "That request is no longer waiting for review. The list has been refreshed.";
        return {
          status: "not-found",
          windowId,
          requestId: targetId,
          reason: "missing",
          supersedingCandidates,
          pendingCount: waiting.length,
          message,
          view: renderStatusListView(
            reader,
            message,
            supersedingNoticeNodes(supersedingCandidates),
          ),
        };
      }

      if (expected !== null && !sameRequestIdentity(expected, match)) {
        if (seq === operationSeq) {
          selectedRequest = null;
        }
        const supersedingCandidates = findSameLabelWaiting(waiting, expected);
        const message = `Request ${cleanText(targetId)} no longer matches the version or identity opened in this window. The list has been refreshed.`;
        return {
          status: "identity-mismatch",
          windowId,
          requestId: targetId,
          reason: "identity-mismatch",
          currentStatus: match.status,
          request: match,
          supersedingCandidates,
          pendingCount: waiting.length,
          message,
          view: renderStatusListView(reader, message, [
            el(
              "p",
              {},
              `Current record status: ${cleanText(match.status)} (${cleanText(match.version)}).`,
            ),
            ...supersedingNoticeNodes(supersedingCandidates),
          ]),
        };
      }

      if (match.status !== "waiting") {
        if (seq === operationSeq && expected !== null) {
          selectedRequest = null;
        }
        const supersedingCandidates = findSameLabelWaiting(waiting, match);
        const answeredDetail =
          match.answeredAt !== null ? ` at ${cleanText(match.answeredAt)}` : "";
        const message = `This request was already ${match.status}${answeredDetail}. The list has been refreshed.`;
        return {
          status: "already-handled",
          windowId,
          requestId: match.id,
          currentStatus: match.status,
          request: match,
          supersedingCandidates,
          pendingCount: waiting.length,
          message,
          view: renderStatusListView(reader, message, [
            el(
              "p",
              {},
              `Current status for ${cleanText(match.itemName)} (${cleanText(match.version)}, ID ${cleanText(match.id)}): ${match.status}${answeredDetail}.`,
            ),
            ...supersedingNoticeNodes(supersedingCandidates),
          ]),
        };
      }

      if (seq === operationSeq) {
        selectedRequest = match;
      }
      const supersedingCandidates = findSameLabelWaiting(waiting, match);
      const notice =
        supersedingCandidates.length > 0
          ? "This request is still waiting. Another waiting request with the same item or label also exists; verify the version and ID before answering."
          : "This request is still waiting. Opening review does not answer it.";
      return {
        status: "handoff-ready",
        windowId,
        request: match,
        supersedingCandidates,
        pendingCount: waiting.length,
        view: detailWithHandoffView(match, notice),
      };
    }

    const win: PendingReviewWindow = {
      windowId,

      async open(notice?: string | null): Promise<PendingWindowResult> {
        const seq = ++operationSeq;
        const result = await controller.open(notice);
        if (seq === operationSeq && result.status === "list") {
          selectedRequest = null;
        }
        return attachWindowId(result);
      },

      async returnToList(notice?: string | null): Promise<PendingWindowResult> {
        const seq = ++operationSeq;
        const result = await controller.returnToList(notice);
        if (seq === operationSeq && result.status === "list") {
          selectedRequest = null;
        }
        return attachWindowId(result);
      },

      async select(values: ActionValues): Promise<PendingWindowResult> {
        if (isAction(values, HANDOFF_PENDING_REVIEW_ACTION)) {
          const handoff = await handoffToReview(values);
          if (handoff.status === "handoff-ready") {
            return {
              status: "detail",
              windowId,
              request: handoff.request,
              view: handoff.view,
            };
          }
          if (handoff.status === "unavailable") {
            return {
              status: "unavailable",
              windowId,
              message: handoff.message,
              view: handoff.view,
            };
          }
          if (handoff.status === "refreshed") {
            return {
              status: "refreshed",
              windowId,
              reason: handoff.reason,
              message: handoff.message,
              view: handoff.view,
            };
          }
          return {
            status: "refreshed",
            windowId,
            reason: "stale-or-missing",
            message: handoff.message,
            view: handoff.view,
          };
        }

        const seq = ++operationSeq;
        const result = await controller.select(values);
        if (seq === operationSeq) {
          if (result.status === "detail") {
            selectedRequest = result.request;
          } else if (
            result.status === "list" ||
            result.status === "refreshed" ||
            result.status === "cancelled"
          ) {
            selectedRequest = null;
          }
        }
        return attachWindowId(result);
      },

      handoffToReview,

      currentRequest(): WaitingRequest | null {
        return selectedRequest;
      },
    };

    windows.set(windowId, win);
    return win;
  }

  return {
    window: getOrCreateWindow,

    async openWindow(windowId: string, notice?: string | null) {
      const win = getOrCreateWindow(windowId);
      const result = await win.open(notice);
      return { window: win, result };
    },

    listWindowIds(): readonly string[] {
      return Object.freeze(Array.from(windows.keys()));
    },
  };
}

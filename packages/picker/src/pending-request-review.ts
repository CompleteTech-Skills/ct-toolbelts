/** View and navigation helpers for reopening unanswered waiting requests. */

import type { WaitingRequest } from "../../core/src/waiting-requests.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const OPEN_PENDING_REQUEST_ACTION = "open-pending-request";
export const CANCEL_PENDING_REQUESTS_ACTION = "cancel-pending-requests";

/** Read-only view of the waiting request queue. This module never answers or consumes requests. */
export type WaitingRequestReader = {
  list(): readonly WaitingRequest[];
};

export type PendingRequestSelection =
  | {
      status: "open";
      request: WaitingRequest;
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
    };

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function operationLabel(operation: WaitingRequest["operation"]): string {
  return operation === "download" ? "Download" : "Load";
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

type RequestDisplayLabels = {
  heading: string;
  button: string;
  operation: string;
  kind: string;
  itemName: string;
  itemId: string;
  version: string;
  reason: string;
  askedAt: string;
};

function countOccurrences(values: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const value of values) {
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return counts;
}

function buildRequestLabels(
  requests: readonly WaitingRequest[],
): RequestDisplayLabels[] {
  const base = requests.map((request) => {
    const operation = operationLabel(request.operation);
    const kind = kindLabel(request.kind);
    const kindLower = kind.toLowerCase();
    const opLower = operation.toLowerCase();
    const itemName = cleanText(request.itemName);
    const itemId = cleanText(request.itemId);
    const version = cleanText(request.version);
    const reason = cleanText(request.reason);
    const askedAt = cleanText(request.askedAt);
    const id = cleanText(request.id);

    return {
      operation,
      kind,
      itemName,
      itemId,
      version,
      reason,
      askedAt,
      id,
      heading: `${operation} ${kindLower}: ${itemName} (${version})`,
      button: `Open review for ${opLower} ${kindLower} of ${itemName} ${version}`,
      headingWithItemId: `${operation} ${kindLower}: ${itemName} (${itemId}, ${version})`,
      buttonWithItemId: `Open review for ${opLower} ${kindLower} of ${itemName} (${itemId}) ${version}`,
      headingWithId: `${operation} ${kindLower}: ${itemName} (${itemId}, ${version}, ${id})`,
      buttonWithId: `Open review for ${opLower} ${kindLower} of ${itemName} (${itemId}, ${id}) ${version}`,
    };
  });

  const baseHeadingCounts = countOccurrences(
    base.map((entry) => entry.heading),
  );
  const baseButtonCounts = countOccurrences(base.map((entry) => entry.button));

  const withItemId = base.map((entry) => {
    const needsItemId =
      (baseHeadingCounts.get(entry.heading) ?? 0) > 1 ||
      (baseButtonCounts.get(entry.button) ?? 0) > 1;
    return {
      ...entry,
      heading: needsItemId ? entry.headingWithItemId : entry.heading,
      button: needsItemId ? entry.buttonWithItemId : entry.button,
    };
  });

  const itemIdHeadingCounts = countOccurrences(
    withItemId.map((entry) => entry.heading),
  );
  const itemIdButtonCounts = countOccurrences(
    withItemId.map((entry) => entry.button),
  );

  return withItemId.map((entry) => {
    const needsId =
      (itemIdHeadingCounts.get(entry.heading) ?? 0) > 1 ||
      (itemIdButtonCounts.get(entry.button) ?? 0) > 1;
    return {
      heading: needsId ? entry.headingWithId : entry.heading,
      button: needsId ? entry.buttonWithId : entry.button,
      operation: entry.operation,
      kind: entry.kind,
      itemName: entry.itemName,
      itemId: entry.itemId,
      version: entry.version,
      reason: entry.reason,
      askedAt: entry.askedAt,
    };
  });
}

function cloneRequest(request: WaitingRequest): WaitingRequest {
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

function nonblankSingleValue(values: ActionValues, key: string): string | null {
  if (!Object.hasOwn(values, key)) return null;
  const entry = values[key];
  if (!Array.isArray(entry) || entry.length !== 1) return null;
  const value = entry[0];
  if (typeof value !== "string" || value.trim().length === 0) return null;
  return value;
}

/** Return unanswered requests in deterministic order without modifying the queue. */
export function listPendingRequests(
  queue: WaitingRequestReader,
): readonly WaitingRequest[] {
  const waiting = queue
    .list()
    .filter((entry) => entry.status === "waiting")
    .map(cloneRequest);

  waiting.sort(
    (left, right) =>
      compareCodeUnits(left.askedAt, right.askedAt) ||
      compareCodeUnits(left.id, right.id),
  );
  return Object.freeze(waiting);
}

function renderRequestEntry(
  request: WaitingRequest,
  labels: RequestDisplayLabels,
): ViewNode {
  return el(
    "section",
    {},
    el("h3", {}, labels.heading),
    el(
      "dl",
      {},
      el("dt", {}, "Request type"),
      el("dd", {}, labels.kind),
      el("dt", {}, "Operation"),
      el("dd", {}, labels.operation),
      el("dt", {}, "Item"),
      el("dd", {}, `${labels.itemName} (${labels.itemId})`),
      el("dt", {}, "Version"),
      el("dd", {}, labels.version),
      el("dt", {}, "Reason"),
      el("dd", {}, labels.reason),
      el("dt", {}, "Asked at"),
      el("dd", {}, labels.askedAt),
    ),
    actionForm(
      OPEN_PENDING_REQUEST_ACTION,
      { requestId: request.id },
      el("button", { type: "submit" }, labels.button),
    ),
  );
}

/** Render unanswered requests so a person can reopen their matching review later. */
export function pendingRequestReviewView(
  queue: WaitingRequestReader,
  notice?: string | null,
): PickerView {
  const pending = listPendingRequests(queue);
  const cleanNotice =
    typeof notice === "string" && notice.trim().length > 0
      ? cleanText(notice.trim())
      : null;

  const body: ViewNode[] = [];
  if (cleanNotice !== null) {
    body.push(el("p", {}, cleanNotice));
  }

  if (pending.length === 0) {
    body.push(
      el("p", {}, "There are no unanswered requests waiting for your review."),
    );
    return {
      title: "Pending requests",
      body,
      announcement: cleanNotice ?? "No unanswered requests waiting.",
    };
  }

  const labels = buildRequestLabels(pending);
  const countText = `${pending.length} unanswered ${pending.length === 1 ? "request" : "requests"} waiting for review.`;
  body.push(
    el(
      "p",
      {},
      "Select a request to reopen its review. Opening this list or a request never approves or answers it.",
    ),
    el("h2", {}, `Unanswered requests: ${pending.length}`),
    ...pending.map((request, index) =>
      renderRequestEntry(request, labels[index]!),
    ),
    actionForm(
      CANCEL_PENDING_REQUESTS_ACTION,
      {},
      el("button", { type: "submit" }, "Close without answering"),
    ),
  );

  return {
    title: "Pending requests",
    body,
    announcement:
      cleanNotice === null ? countText : `${cleanNotice} ${countText}`,
  };
}

/** Recheck the queue and resolve a navigation selection without answering or consuming any entry. */
export function readPendingRequestSelection(
  values: ActionValues,
  queue: WaitingRequestReader,
): PendingRequestSelection {
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    const message =
      "Choose one unanswered request to reopen. The list has been refreshed.";
    return {
      status: "refreshed",
      reason: "invalid-selection",
      message,
      view: pendingRequestReviewView(queue, message),
    };
  }

  if (Object.hasOwn(values, "action")) {
    const action = nonblankSingleValue(values, "action");
    if (action === CANCEL_PENDING_REQUESTS_ACTION) {
      const message =
        "Closed without answering. Unanswered requests are still waiting.";
      return {
        status: "cancelled",
        message,
        view: pendingRequestReviewView(queue, message),
      };
    }
    if (action !== OPEN_PENDING_REQUEST_ACTION) {
      const message =
        "The selected action is not valid. The list has been refreshed.";
      return {
        status: "refreshed",
        reason: "invalid-selection",
        message,
        view: pendingRequestReviewView(queue, message),
      };
    }
  }

  const requestId = nonblankSingleValue(values, "requestId");
  if (requestId === null) {
    const message =
      "Choose one unanswered request to reopen. The list has been refreshed.";
    return {
      status: "refreshed",
      reason: "invalid-selection",
      message,
      view: pendingRequestReviewView(queue, message),
    };
  }

  const match = listPendingRequests(queue).find(
    (entry) => entry.id === requestId,
  );
  if (!match) {
    const message =
      "That request is no longer waiting for review. The list has been refreshed.";
    return {
      status: "refreshed",
      reason: "stale-or-missing",
      message,
      view: pendingRequestReviewView(queue, message),
    };
  }

  return {
    status: "open",
    request: match,
  };
}

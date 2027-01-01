/** Read-only reopened waiting inbox page composing navigation and detail return helpers. */

import type { WaitingRequest } from "../../core/src/waiting-requests.ts";
import {
  BACK_TO_PENDING_REQUESTS_ACTION,
  CANCEL_PENDING_REQUESTS_ACTION,
  OPEN_PENDING_REQUEST_ACTION,
  RETRY_PENDING_REQUESTS_ACTION,
  createPendingSelectionReturn,
  pendingRequestDetailView,
  type AsyncWaitingRequestReader,
} from "./pending-selection-return.ts";
import { createReopenedPendingNavigation } from "./reopened-pending-navigation.ts";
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

export const ANSWER_PENDING_REQUEST_ACTION = "answer-pending-request";

export type WaitingResponseChoice = "yes" | "no";

export type WaitingRequestFingerprint = Readonly<{
  id: string;
  kind: WaitingRequest["kind"];
  itemId: string;
  itemName: string;
  version: string;
  operation: WaitingRequest["operation"];
  reason: string;
  askedAt: string;
  status: "waiting";
  answeredAt: null;
}>;

export type WaitingResponseIntention = Readonly<{
  requestId: string;
  choice: WaitingResponseChoice;
  request: WaitingRequestFingerprint;
  by: "person";
  grantsPermission: false;
  startsLoad: false;
}>;

export type WaitingInboxPageResult =
  | {
      status: "list";
      view: PickerView;
      grantsPermission: false;
      startsLoad: false;
    }
  | {
      status: "detail";
      request: WaitingRequest;
      view: PickerView;
      grantsPermission: false;
      startsLoad: false;
    }
  | {
      status: "response-intention";
      intention: WaitingResponseIntention;
      message: string;
      view: PickerView;
      grantsPermission: false;
      startsLoad: false;
    }
  | {
      status: "refreshed";
      reason: "invalid-selection" | "stale-or-missing" | "replaced-or-resolved";
      message: string;
      view: PickerView;
      grantsPermission: false;
      startsLoad: false;
    }
  | {
      status: "closed";
      message: string;
      view: PickerView;
      grantsPermission: false;
      startsLoad: false;
    }
  | {
      status: "unavailable";
      message: string;
      view: PickerView;
      grantsPermission: false;
      startsLoad: false;
    };

export type WaitingInboxPage = {
  open(notice?: string | null): Promise<WaitingInboxPageResult>;
  select(values: ActionValues): Promise<WaitingInboxPageResult>;
  returnToList(notice?: string | null): Promise<WaitingInboxPageResult>;
  close(notice?: string | null): Promise<WaitingInboxPageResult>;
};

const REPLACED_OR_RESOLVED_MESSAGE =
  "That request has already been resolved or replaced. No earlier reply was recorded. The list has been refreshed.";

const INVALID_SELECTION_MESSAGE =
  "Choose one current pending request and a valid reply. The list has been refreshed.";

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
  return nonblankSingleValue(values, "action") === expected;
}

function freezeFingerprint(request: WaitingRequest): WaitingRequestFingerprint {
  if (request.status !== "waiting" || request.answeredAt !== null) {
    throw new TypeError("Only waiting requests can produce a reply intention");
  }
  return Object.freeze({
    id: request.id,
    kind: request.kind,
    itemId: request.itemId,
    itemName: request.itemName,
    version: request.version,
    operation: request.operation,
    reason: request.reason,
    askedAt: request.askedAt,
    status: "waiting" as const,
    answeredAt: null,
  });
}

function sameRecord(
  left: {
    id: string;
    kind: string;
    itemId: string;
    itemName: string;
    version: string;
    operation: string;
    reason: string;
    askedAt: string;
  },
  right: WaitingRequest,
): boolean {
  return (
    right.status === "waiting" &&
    right.answeredAt === null &&
    left.id === right.id &&
    left.kind === right.kind &&
    left.itemId === right.itemId &&
    left.itemName === right.itemName &&
    left.version === right.version &&
    left.operation === right.operation &&
    left.reason === right.reason &&
    left.askedAt === right.askedAt
  );
}

function readAnswerSubmission(values: ActionValues): {
  choice: WaitingResponseChoice;
  record: {
    id: string;
    kind: string;
    itemId: string;
    itemName: string;
    version: string;
    operation: string;
    reason: string;
    askedAt: string;
  };
} | null {
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    return null;
  }
  const choice = nonblankSingleValue(values, "choice");
  if (choice !== "yes" && choice !== "no") return null;

  const id = nonblankSingleValue(values, "requestId");
  const kind = nonblankSingleValue(values, "kind");
  const itemId = nonblankSingleValue(values, "itemId");
  const itemName = nonblankSingleValue(values, "itemName");
  const version = nonblankSingleValue(values, "version");
  const operation = nonblankSingleValue(values, "operation");
  const reason = nonblankSingleValue(values, "reason");
  const askedAt = nonblankSingleValue(values, "askedAt");

  if (
    id === null ||
    kind === null ||
    itemId === null ||
    itemName === null ||
    version === null ||
    operation === null ||
    reason === null ||
    askedAt === null
  ) {
    return null;
  }

  return {
    choice,
    record: {
      id,
      kind,
      itemId,
      itemName,
      version,
      operation,
      reason,
      askedAt,
    },
  };
}

function waitingInboxDetailView(
  request: WaitingRequest,
  notice?: string | null,
): PickerView {
  const base = pendingRequestDetailView(request, notice);
  const itemName = cleanText(request.itemName);
  const version = cleanText(request.version);
  const requestId = cleanText(request.id);
  const operation = cleanText(request.operation);
  const kindLower = kindLabel(request.kind).toLowerCase();
  const hiddenBase: Record<string, string> = {
    requestId: request.id,
    kind: request.kind,
    itemId: request.itemId,
    itemName: request.itemName,
    version: request.version,
    operation: request.operation,
    reason: request.reason,
    askedAt: request.askedAt,
  };

  const body: ViewNode[] = [
    ...base.body,
    el(
      "p",
      {},
      "Submitting a choice returns a response intention for this exact waiting request. It does not grant permission or start a load.",
    ),
    actionForm(
      ANSWER_PENDING_REQUEST_ACTION,
      { ...hiddenBase, choice: "yes" },
      el(
        "button",
        { type: "submit" },
        `Record yes intention for ${operation} ${kindLower} of ${itemName} (${version}, ${requestId})`,
      ),
    ),
    actionForm(
      ANSWER_PENDING_REQUEST_ACTION,
      { ...hiddenBase, choice: "no" },
      el(
        "button",
        { type: "submit" },
        `Record no intention for ${operation} ${kindLower} of ${itemName} (${version}, ${requestId})`,
      ),
    ),
  ];

  return {
    title: base.title,
    body,
    announcement: base.announcement,
  };
}

function responseIntentionView(
  intention: WaitingResponseIntention,
  message: string,
): PickerView {
  const itemName = cleanText(intention.request.itemName);
  const version = cleanText(intention.request.version);
  const requestId = cleanText(intention.requestId);
  const operation = cleanText(intention.request.operation);
  const askedAt = cleanText(intention.request.askedAt);

  return {
    title: "Response intention recorded",
    body: [
      el("p", {}, message),
      el(
        "dl",
        {},
        el("dt", {}, "Choice"),
        el("dd", {}, intention.choice),
        el("dt", {}, "Item"),
        el("dd", {}, `${itemName} (${cleanText(intention.request.itemId)})`),
        el("dt", {}, "Operation"),
        el("dd", {}, operation),
        el("dt", {}, "Version"),
        el("dd", {}, version),
        el("dt", {}, "Asked at"),
        el("dd", {}, askedAt),
        el("dt", {}, "Request ID"),
        el("dd", {}, requestId),
      ),
      el(
        "p",
        {},
        "This response intention does not grant permission or start a load.",
      ),
      actionForm(
        BACK_TO_PENDING_REQUESTS_ACTION,
        {},
        el("button", { type: "submit" }, "Back to pending requests"),
      ),
    ],
    announcement: message,
  };
}

function withNoSideEffects(
  result:
    | { status: "list"; view: PickerView }
    | { status: "detail"; request: WaitingRequest; view: PickerView }
    | {
        status: "refreshed";
        reason: "invalid-selection" | "stale-or-missing";
        message: string;
        view: PickerView;
      }
    | { status: "cancelled"; message: string; view: PickerView }
    | { status: "unavailable"; message: string; view: PickerView },
): WaitingInboxPageResult {
  if (result.status === "cancelled") {
    return {
      status: "closed",
      message: result.message,
      view: result.view,
      grantsPermission: false,
      startsLoad: false,
    };
  }
  return {
    ...result,
    grantsPermission: false,
    startsLoad: false,
  };
}

/**
 * Create a read-only reopened waiting inbox page backed by an injected async queue.
 * Rebuilds the inbox on page entry, shows selected request details, rechecks the
 * queue on return or reply submission, and returns only a response intention tied
 * to the exact pending record. Never grants permission or starts a load.
 */
export function createWaitingInboxPage(
  queue: AsyncWaitingRequestReader,
): WaitingInboxPage {
  const navigation = createReopenedPendingNavigation(queue);
  const selectionReturn = createPendingSelectionReturn(queue);
  let activeDetail: WaitingRequest | null = null;

  async function refreshWithMessage(
    reason: "invalid-selection" | "replaced-or-resolved",
    message: string,
  ): Promise<WaitingInboxPageResult> {
    activeDetail = null;
    const reopened = await navigation.open(message);
    if (reopened.status === "unavailable") {
      return {
        status: "unavailable",
        message: reopened.message,
        view: reopened.view,
        grantsPermission: false,
        startsLoad: false,
      };
    }
    return {
      status: "refreshed",
      reason,
      message,
      view: reopened.view,
      grantsPermission: false,
      startsLoad: false,
    };
  }

  return {
    async open(notice?: string | null): Promise<WaitingInboxPageResult> {
      activeDetail = null;
      return withNoSideEffects(await selectionReturn.open(notice));
    },

    async returnToList(
      notice?: string | null,
    ): Promise<WaitingInboxPageResult> {
      activeDetail = null;
      return withNoSideEffects(await selectionReturn.returnToList(notice));
    },

    async close(notice?: string | null): Promise<WaitingInboxPageResult> {
      activeDetail = null;
      const result = await selectionReturn.select({
        action: [CANCEL_PENDING_REQUESTS_ACTION],
      });
      if (result.status !== "cancelled") {
        return withNoSideEffects(result);
      }
      const message =
        typeof notice === "string" && notice.trim().length > 0
          ? cleanText(notice.trim())
          : result.message;
      return {
        status: "closed",
        message,
        view: result.view,
        grantsPermission: false,
        startsLoad: false,
      };
    },

    async select(values: ActionValues): Promise<WaitingInboxPageResult> {
      if (isAction(values, BACK_TO_PENDING_REQUESTS_ACTION)) {
        activeDetail = null;
        return withNoSideEffects(await selectionReturn.select(values));
      }

      if (isAction(values, CANCEL_PENDING_REQUESTS_ACTION)) {
        activeDetail = null;
        return withNoSideEffects(await selectionReturn.select(values));
      }

      if (isAction(values, RETRY_PENDING_REQUESTS_ACTION)) {
        activeDetail = null;
        return withNoSideEffects(await selectionReturn.select(values));
      }

      if (isAction(values, ANSWER_PENDING_REQUEST_ACTION)) {
        const submission = readAnswerSubmission(values);
        if (submission === null) {
          return refreshWithMessage(
            "invalid-selection",
            INVALID_SELECTION_MESSAGE,
          );
        }

        const expected = activeDetail;
        if (expected === null || !sameRecord(submission.record, expected)) {
          return refreshWithMessage(
            "invalid-selection",
            INVALID_SELECTION_MESSAGE,
          );
        }

        const fresh = await navigation.select({
          action: [OPEN_PENDING_REQUEST_ACTION],
          requestId: [submission.record.id],
        });
        if (fresh.status === "unavailable") {
          return {
            status: "unavailable",
            message: fresh.message,
            view: fresh.view,
            grantsPermission: false,
            startsLoad: false,
          };
        }
        if (fresh.status !== "open") {
          activeDetail = null;
          return {
            status: "refreshed",
            reason: "replaced-or-resolved",
            message: REPLACED_OR_RESOLVED_MESSAGE,
            view: fresh.view,
            grantsPermission: false,
            startsLoad: false,
          };
        }

        if (
          !sameRecord(submission.record, fresh.request) ||
          !sameRecord(expected, fresh.request)
        ) {
          return refreshWithMessage(
            "replaced-or-resolved",
            REPLACED_OR_RESOLVED_MESSAGE,
          );
        }

        activeDetail = null;
        const intention: WaitingResponseIntention = Object.freeze({
          requestId: fresh.request.id,
          choice: submission.choice,
          request: freezeFingerprint(fresh.request),
          by: "person" as const,
          grantsPermission: false as const,
          startsLoad: false as const,
        });
        const message = `Recorded ${submission.choice} response intention for ${cleanText(fresh.request.itemName)} (${cleanText(fresh.request.version)}, ${cleanText(fresh.request.id)}).`;
        return {
          status: "response-intention",
          intention,
          message,
          view: responseIntentionView(intention, message),
          grantsPermission: false,
          startsLoad: false,
        };
      }

      const result = await selectionReturn.select(values);
      if (result.status === "detail") {
        activeDetail = result.request;
        return {
          status: "detail",
          request: result.request,
          view: waitingInboxDetailView(result.request),
          grantsPermission: false,
          startsLoad: false,
        };
      }
      activeDetail = null;
      return withNoSideEffects(result);
    },
  };
}

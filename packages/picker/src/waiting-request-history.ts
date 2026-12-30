/** Read-only chronology for a returning person reviewing requests for an item. */

import type { WaitingRequest } from "../../core/src/waiting-requests.ts";
import {
  createReopenedPendingNavigation,
  OPEN_PENDING_REQUEST_ACTION,
  type AsyncWaitingRequestReader,
  type ReopenedPendingSelection,
} from "./reopened-pending-navigation.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export type WaitingRequestHistoryResult =
  | {
      status: "ready";
      itemId: string;
      requests: readonly WaitingRequest[];
      view: PickerView;
    }
  | { status: "unavailable"; message: string; view: PickerView };

export type WaitingRequestHistory = {
  open(itemId: string): Promise<WaitingRequestHistoryResult>;
  select(
    values: ActionValues,
  ): Promise<ReopenedPendingSelection | WaitingRequestHistoryResult>;
};

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function cleanText(value: string): string {
  return value.replace(
    /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu,
    "",
  );
}

function unavailable(): WaitingRequestHistoryResult {
  const message =
    "Saved request history is unavailable right now. Try again to reload it.";
  return {
    status: "unavailable",
    message,
    view: {
      title: "Request history",
      body: [el("p", {}, message)],
      announcement: message,
    },
  };
}

function entryView(request: WaitingRequest): ViewNode {
  const status =
    request.status === "waiting"
      ? "Pending"
      : request.status === "approved"
        ? "Resolved: approved"
        : "Resolved: refused";
  const fields: ViewNode[] = [
    el("dt", {}, "Asked at"),
    el("dd", {}, cleanText(request.askedAt)),
    el("dt", {}, "Status"),
    el("dd", {}, status),
    el("dt", {}, "Reason"),
    el("dd", {}, cleanText(request.reason)),
    el("dt", {}, "Operation"),
    el("dd", {}, request.operation === "download" ? "Download" : "Load"),
    el("dt", {}, "Version"),
    el("dd", {}, cleanText(request.version)),
  ];
  if (request.answeredAt !== null) {
    fields.push(
      el("dt", {}, "Answered at"),
      el("dd", {}, cleanText(request.answeredAt)),
    );
  }
  const children: ViewNode[] = [
    el(
      "h3",
      {},
      `${request.operation === "download" ? "Download" : "Load"} request · ${cleanText(request.version)}`,
    ),
    el("dl", {}, ...fields),
  ];
  if (request.status === "waiting") {
    children.push(
      actionForm(
        OPEN_PENDING_REQUEST_ACTION,
        { requestId: request.id },
        el(
          "button",
          { type: "submit" },
          `Open pending entry ${cleanText(request.id)}`,
        ),
      ),
    );
  }
  return el("section", {}, ...children);
}

function historyView(
  itemId: string,
  requests: readonly WaitingRequest[],
): PickerView {
  return {
    title: "Request history",
    body: [
      el(
        "h2",
        {},
        `Request history for ${cleanText(requests[0]?.itemName ?? itemId)}`,
      ),
      el(
        "p",
        {},
        "Elapsed time does not answer a request. Pending entries remain unanswered until a person responds.",
      ),
      ...(requests.length === 0
        ? [el("p", {}, "No saved requests for this item.")]
        : requests.map(entryView)),
    ],
    announcement: `${requests.length} saved ${requests.length === 1 ? "request" : "requests"}.`,
  };
}

/** Build an immutable, read-only history and use pending navigation for exact entry reopening. */
export function createWaitingRequestHistory(
  queue: AsyncWaitingRequestReader,
): WaitingRequestHistory {
  if (
    queue === null ||
    typeof queue !== "object" ||
    typeof queue.list !== "function"
  ) {
    throw new TypeError("queue.list must be a function");
  }
  const navigation = createReopenedPendingNavigation(queue);
  const itemByRequestId = new Map<string, string>();

  async function read(itemId: string): Promise<WaitingRequestHistoryResult> {
    try {
      const requests = (await queue.list())
        .filter((request) => request.itemId === itemId)
        .map((request) => Object.freeze({ ...request }))
        .sort(
          (left, right) =>
            compareCodeUnits(left.askedAt, right.askedAt) ||
            compareCodeUnits(left.id, right.id),
        );
      for (const request of requests)
        itemByRequestId.set(request.id, request.itemId);
      const frozen = Object.freeze(requests);
      return {
        status: "ready",
        itemId,
        requests: frozen,
        view: historyView(itemId, frozen),
      };
    } catch {
      return unavailable();
    }
  }

  return {
    open: read,
    async select(values) {
      const idValues =
        values !== null && typeof values === "object"
          ? values.requestId
          : undefined;
      const id =
        Array.isArray(idValues) && idValues.length === 1
          ? idValues[0]
          : undefined;
      const itemId =
        typeof id === "string" ? itemByRequestId.get(id) : undefined;
      const selected = await navigation.select(values);
      if (
        selected.status === "open" ||
        selected.status === "unavailable" ||
        itemId === undefined
      )
        return selected;
      return read(itemId);
    },
  };
}

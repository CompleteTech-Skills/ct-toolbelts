/** Read-only side-by-side history of download and load questions. */

import type { WaitingRequest } from "../../core/src/waiting-requests.ts";
import {
  createWaitingRequestHistory,
  type WaitingRequestHistoryResult,
} from "./waiting-request-history.ts";
import type {
  AsyncWaitingRequestReader,
  ReopenedPendingSelection,
} from "./reopened-pending-navigation.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export type WaitingOperationPair = {
  readonly itemId: string;
  readonly itemName: string;
  readonly version: string;
  readonly downloads: readonly WaitingRequest[];
  readonly loads: readonly WaitingRequest[];
};

export type WaitingOperationPairsResult =
  | (WaitingRequestHistoryResult & {
      status: "ready";
      pairs: readonly WaitingOperationPair[];
    })
  | Extract<WaitingRequestHistoryResult, { status: "unavailable" }>;

export type WaitingOperationPairs = {
  open(itemId: string): Promise<WaitingOperationPairsResult>;
  select(
    values: ActionValues,
  ): Promise<ReopenedPendingSelection | WaitingOperationPairsResult>;
};

function safe(value: string): string {
  return value.replace(
    /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu,
    "",
  );
}

function operationCell(
  operation: "download" | "load",
  requests: readonly WaitingRequest[],
): ViewNode {
  if (requests.length === 0) {
    return el("td", {}, `No recorded ${operation} question`);
  }
  return el(
    "td",
    {},
    ...requests.map((request) => {
      const label = operation === "download" ? "Download" : "Load";
      const status =
        request.status === "waiting"
          ? "Waiting"
          : request.status === "approved"
            ? "Approved"
            : "Refused";
      const details: ViewNode[] = [
        el("p", {}, `${label} request ${safe(request.id)}`),
        el(
          "dl",
          {},
          el("dt", {}, "Asked at"),
          el("dd", {}, safe(request.askedAt)),
          el("dt", {}, "Reason"),
          el("dd", {}, safe(request.reason)),
          el("dt", {}, "Status"),
          el("dd", {}, status),
        ),
      ];
      if (request.answeredAt !== null) {
        details.push(el("p", {}, `Answered at ${safe(request.answeredAt)}`));
      }
      if (request.status === "waiting") {
        details.push(
          actionForm(
            "open-pending-request",
            { requestId: request.id },
            el(
              "button",
              { type: "submit" },
              `Open request ${safe(request.id)}`,
            ),
          ),
        );
      }
      return el("section", {}, ...details);
    }),
  );
}

function pairsView(
  itemName: string,
  pairs: readonly WaitingOperationPair[],
): PickerView {
  const body: ViewNode[] = [
    el("h2", {}, `Request history for ${safe(itemName)}`),
    el(
      "p",
      {},
      "A missing operation means no question was recorded for it. It does not mean that operation was approved or refused.",
    ),
  ];
  if (pairs.length === 0) {
    body.push(el("p", {}, "No saved requests for this item."));
  } else {
    body.push(
      el(
        "table",
        {},
        el(
          "thead",
          {},
          el(
            "tr",
            {},
            el("th", {}, "Version"),
            el("th", {}, "Download"),
            el("th", {}, "Load"),
          ),
        ),
        el(
          "tbody",
          {},
          ...pairs.map((pair) =>
            el(
              "tr",
              {},
              el("th", {}, safe(pair.version)),
              operationCell("download", pair.downloads),
              operationCell("load", pair.loads),
            ),
          ),
        ),
      ),
    );
  }
  return {
    title: "Download and load request history",
    body,
    announcement: `${pairs.length} item ${pairs.length === 1 ? "version" : "versions"} with saved questions.`,
  };
}

function makePairs(
  requests: readonly WaitingRequest[],
): readonly WaitingOperationPair[] {
  const groups = new Map<
    string,
    {
      itemId: string;
      itemName: string;
      version: string;
      downloads: WaitingRequest[];
      loads: WaitingRequest[];
    }
  >();
  for (const request of requests) {
    const key = JSON.stringify([request.itemId, request.version]);
    let group = groups.get(key);
    if (group === undefined) {
      group = {
        itemId: request.itemId,
        itemName: request.itemName,
        version: request.version,
        downloads: [],
        loads: [],
      };
      groups.set(key, group);
    }
    group[request.operation === "download" ? "downloads" : "loads"].push(
      request,
    );
  }
  return Object.freeze(
    [...groups.values()].map((group) =>
      Object.freeze({
        itemId: group.itemId,
        itemName: group.itemName,
        version: group.version,
        downloads: Object.freeze([...group.downloads]),
        loads: Object.freeze([...group.loads]),
      }),
    ),
  );
}

/** Pair exact item ID and version histories while preserving each request entry. */
export function createWaitingOperationPairs(
  queue: AsyncWaitingRequestReader,
): WaitingOperationPairs {
  const history = createWaitingRequestHistory(queue);
  const itemByRequestId = new Map<string, string>();
  async function open(itemId: string): Promise<WaitingOperationPairsResult> {
    const result = await history.open(itemId);
    if (result.status === "unavailable") return result;
    for (const request of result.requests)
      itemByRequestId.set(request.id, itemId);
    const pairs = makePairs(result.requests);
    return {
      ...result,
      pairs,
      view: pairsView(result.requests[0]?.itemName ?? itemId, pairs),
    };
  }
  return {
    open,
    async select(values) {
      const result = await history.select(values);
      if (result.status !== "ready") return result;
      if ("itemId" in result) return open(result.itemId);
      const rawId =
        values !== null && typeof values === "object"
          ? values.requestId
          : undefined;
      const id =
        Array.isArray(rawId) && rawId.length === 1 ? rawId[0] : undefined;
      const itemId =
        typeof id === "string" ? itemByRequestId.get(id) : undefined;
      return itemId === undefined ? result : open(itemId);
    },
  };
}

/** Session-local unread navigation for requests that are still waiting. */

import type { WaitingRequest } from "../../core/src/waiting-requests.ts";
import {
  listPendingRequests,
  pendingRequestReviewView,
  type WaitingRequestReader,
} from "./pending-request-review.ts";
import {
  pendingRequestDetailView,
  type AsyncWaitingRequestReader,
} from "./pending-selection-return.ts";
import { el, type PickerView } from "./picker-view.ts";

export type PendingInboxEntry = {
  readonly request: WaitingRequest;
  readonly viewed: boolean;
};

export type PendingInboxUnreadResult =
  | {
      readonly status: "list";
      readonly requests: readonly PendingInboxEntry[];
      readonly view: PickerView;
    }
  | {
      readonly status: "detail";
      readonly request: WaitingRequest;
      readonly view: PickerView;
    }
  | {
      readonly status: "complete";
      readonly requests: readonly PendingInboxEntry[];
      readonly view: PickerView;
    }
  | {
      readonly status: "unavailable";
      readonly message: string;
      readonly view: PickerView;
    };

export type PendingInboxUnread = {
  open(): Promise<PendingInboxUnreadResult>;
  next(): Promise<PendingInboxUnreadResult>;
};

const UNAVAILABLE_MESSAGE =
  "Pending requests are unavailable right now. This does not mean the queue is empty. Try again to reload the list.";

function identity(request: WaitingRequest): string {
  return JSON.stringify([
    request.id,
    request.kind,
    request.itemId,
    request.itemName,
    request.version,
    request.operation,
    request.reason,
    request.askedAt,
  ]);
}

function snapshotReader(
  requests: readonly WaitingRequest[],
): WaitingRequestReader {
  return { list: () => requests };
}

function listView(
  requests: readonly WaitingRequest[],
  viewed: ReadonlySet<string>,
): PickerView {
  const base = pendingRequestReviewView(snapshotReader(requests));
  const body = requests.map((request) =>
    el(
      "p",
      {},
      `${request.itemName} (${request.operation}, ${request.version}): ${viewed.has(identity(request)) ? "opened this visit" : "needs a first look"}`,
    ),
  );
  return { ...base, body: [...body, ...base.body] };
}

function unavailable(): PendingInboxUnreadResult {
  const view: PickerView = {
    title: "Pending requests",
    body: [],
    announcement: UNAVAILABLE_MESSAGE,
  };
  return { status: "unavailable", message: UNAVAILABLE_MESSAGE, view };
}

/** Create a fresh visit. Viewed state lives only in this controller instance. */
export function createPendingInboxUnread(
  reader: AsyncWaitingRequestReader,
): PendingInboxUnread {
  if (
    reader === null ||
    typeof reader !== "object" ||
    typeof reader.list !== "function"
  ) {
    throw new TypeError("reader.list must be a function");
  }

  const viewed = new Set<string>();

  async function current(): Promise<readonly WaitingRequest[] | null> {
    try {
      const entries = await reader.list();
      if (!Array.isArray(entries)) return null;
      return listPendingRequests(snapshotReader(entries));
    } catch {
      return null;
    }
  }

  function entries(
    requests: readonly WaitingRequest[],
  ): readonly PendingInboxEntry[] {
    return Object.freeze(
      requests.map((request) =>
        Object.freeze({ request, viewed: viewed.has(identity(request)) }),
      ),
    );
  }

  return {
    async open(): Promise<PendingInboxUnreadResult> {
      const requests = await current();
      if (requests === null) return unavailable();
      return {
        status: "list",
        requests: entries(requests),
        view: listView(requests, viewed),
      };
    },

    async next(): Promise<PendingInboxUnreadResult> {
      const requests = await current();
      if (requests === null) return unavailable();
      const candidate = requests.find(
        (request) => !viewed.has(identity(request)),
      );
      if (candidate === undefined) {
        return {
          status: "complete",
          requests: entries(requests),
          view: {
            ...listView(requests, viewed),
            announcement:
              "You have opened every request currently waiting. New requests will appear when you check again.",
          },
        };
      }

      try {
        const view = pendingRequestDetailView(candidate);
        viewed.add(identity(candidate));
        return { status: "detail", request: candidate, view };
      } catch {
        return unavailable();
      }
    },
  };
}

/** Item-centred read-only view and navigation helpers for waiting requests. */

import type { WaitingRequest } from "../../core/src/waiting-requests.ts";
import {
  CANCEL_PENDING_REQUESTS_ACTION,
  OPEN_PENDING_REQUEST_ACTION,
  listPendingRequests,
  readPendingRequestSelection,
  type WaitingRequestReader,
} from "./pending-request-review.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export { CANCEL_PENDING_REQUESTS_ACTION, OPEN_PENDING_REQUEST_ACTION };
export const OPEN_PENDING_ITEM_ACTION = "open-pending-item";
export const RETURN_TO_PENDING_ITEMS_ACTION = "return-to-pending-items";

export type PendingVersionGroup = Readonly<{
  version: string;
  requests: readonly WaitingRequest[];
  downloadReasons: readonly string[];
  loadReasons: readonly string[];
}>;

export type PendingItemGroup = Readonly<{
  itemId: string;
  displayName: string;
  itemNames: readonly string[];
  versions: readonly PendingVersionGroup[];
  requests: readonly WaitingRequest[];
  requestCount: number;
  versionCount: number;
  downloadCount: number;
  loadCount: number;
}>;

export type PendingItemViewResult =
  | {
      status: "item";
      group: PendingItemGroup;
      view: PickerView;
    }
  | {
      status: "overview";
      reason: "invalid-item" | "item-missing";
      message: string;
      view: PickerView;
    }
  | {
      status: "cancelled";
      message: string;
      view: PickerView;
    };

export type PendingItemRequestSelection =
  | {
      status: "open";
      itemId: string;
      request: WaitingRequest;
      returnAction: ActionValues;
    }
  | {
      status: "item";
      reason: "stale-or-missing" | "invalid-selection";
      itemId: string;
      message: string;
      group: PendingItemGroup;
      view: PickerView;
    }
  | {
      status: "overview";
      reason: "stale-or-missing" | "invalid-selection";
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

function cleanNoticeText(notice?: string | null): string | null {
  if (typeof notice !== "string" || notice.trim().length === 0) return null;
  const cleaned = cleanText(notice.trim());
  return cleaned.length > 0 ? cleaned : null;
}

function countOccurrences(values: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const value of values) {
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return counts;
}

function nonblankSingleValue(values: ActionValues, key: string): string | null {
  if (!Object.hasOwn(values, key)) return null;
  const entry = values[key];
  if (!Array.isArray(entry) || entry.length !== 1) return null;
  const value = entry[0];
  if (typeof value !== "string" || value.trim().length === 0) return null;
  return value;
}

function isActionValuesObject(values: unknown): values is ActionValues {
  return (
    values !== null && typeof values === "object" && !Array.isArray(values)
  );
}

/**
 * Group unanswered waiting requests by itemId, then by version, without
 * merging same-name items or modifying the underlying queue.
 */
export function groupPendingRequestsByItem(
  queue: WaitingRequestReader,
): readonly PendingItemGroup[] {
  const pending = listPendingRequests(queue);
  const byItem = new Map<string, WaitingRequest[]>();

  for (const request of pending) {
    const bucket = byItem.get(request.itemId);
    if (bucket) {
      bucket.push(request);
    } else {
      byItem.set(request.itemId, [request]);
    }
  }

  const groups: PendingItemGroup[] = [];
  for (const [itemId, itemRequests] of byItem.entries()) {
    const rawNames = new Set<string>();
    const byVersion = new Map<string, WaitingRequest[]>();
    let downloadCount = 0;
    let loadCount = 0;

    for (const request of itemRequests) {
      rawNames.add(request.itemName);
      if (request.operation === "download") {
        downloadCount += 1;
      } else {
        loadCount += 1;
      }
      const versionBucket = byVersion.get(request.version);
      if (versionBucket) {
        versionBucket.push(request);
      } else {
        byVersion.set(request.version, [request]);
      }
    }

    const versions: PendingVersionGroup[] = [];
    const sortedVersions = Array.from(byVersion.keys()).sort(compareCodeUnits);
    for (const version of sortedVersions) {
      const versionRequests = [...byVersion.get(version)!].sort(
        (left, right) =>
          compareCodeUnits(left.operation, right.operation) ||
          compareCodeUnits(left.askedAt, right.askedAt) ||
          compareCodeUnits(left.id, right.id),
      );
      const downloadReasons = versionRequests
        .filter((entry) => entry.operation === "download")
        .map((entry) => entry.reason);
      const loadReasons = versionRequests
        .filter((entry) => entry.operation === "load")
        .map((entry) => entry.reason);

      versions.push(
        Object.freeze({
          version,
          requests: Object.freeze(versionRequests),
          downloadReasons: Object.freeze(downloadReasons),
          loadReasons: Object.freeze(loadReasons),
        }),
      );
    }

    const orderedRequests = versions.flatMap((entry) => entry.requests);
    const cleanedFirst = cleanText(itemRequests[0]!.itemName);
    const displayName = cleanedFirst.length > 0 ? cleanedFirst : "Unnamed item";
    const itemNames = Array.from(rawNames).sort(compareCodeUnits);

    groups.push(
      Object.freeze({
        itemId,
        displayName,
        itemNames: Object.freeze(itemNames),
        versions: Object.freeze(versions),
        requests: Object.freeze(orderedRequests),
        requestCount: orderedRequests.length,
        versionCount: versions.length,
        downloadCount,
        loadCount,
      }),
    );
  }

  groups.sort(
    (left, right) =>
      compareCodeUnits(left.displayName, right.displayName) ||
      compareCodeUnits(left.itemId, right.itemId),
  );
  return Object.freeze(groups);
}

type ItemDisplayLabels = {
  heading: string;
  button: string;
  itemId: string;
  displayName: string;
};

function buildItemLabels(
  groups: readonly PendingItemGroup[],
): ItemDisplayLabels[] {
  const base = groups.map((group) => {
    const cleanId = cleanText(group.itemId);
    return {
      itemId: cleanId,
      displayName: group.displayName,
      heading: group.displayName,
      button: `Open requests for ${group.displayName}`,
      headingWithId: `${group.displayName} (${cleanId})`,
      buttonWithId: `Open requests for ${group.displayName} (${cleanId})`,
    };
  });

  const headingCounts = countOccurrences(base.map((entry) => entry.heading));
  const buttonCounts = countOccurrences(base.map((entry) => entry.button));

  return base.map((entry) => {
    const collides =
      (headingCounts.get(entry.heading) ?? 0) > 1 ||
      (buttonCounts.get(entry.button) ?? 0) > 1;
    return {
      heading: collides ? entry.headingWithId : entry.heading,
      button: collides ? entry.buttonWithId : entry.button,
      itemId: entry.itemId,
      displayName: entry.displayName,
    };
  });
}

type ItemRequestLabels = {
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

function buildItemRequestLabels(
  group: PendingItemGroup,
): Map<string, ItemRequestLabels> {
  const cleanItemId = cleanText(group.itemId);
  const base = group.requests.map((request) => {
    const operation = operationLabel(request.operation);
    const kind = kindLabel(request.kind);
    const opLower = operation.toLowerCase();
    const kindLower = kind.toLowerCase();
    const itemName = cleanText(request.itemName);
    const version = cleanText(request.version);
    const reason = cleanText(request.reason);
    const askedAt = cleanText(request.askedAt);
    const id = cleanText(request.id);

    return {
      requestId: request.id,
      operation,
      kind,
      itemName,
      itemId: cleanItemId,
      version,
      reason,
      askedAt,
      heading: `${operation} ${kindLower} (${version})`,
      button: `Open review for ${opLower} ${kindLower} of ${group.displayName} ${version}`,
      headingWithId: `${operation} ${kindLower} (${version}, ${id})`,
      buttonWithId: `Open review for ${opLower} ${kindLower} of ${group.displayName} (${cleanItemId}, ${id}) ${version}`,
    };
  });

  const headingCounts = countOccurrences(base.map((entry) => entry.heading));
  const buttonCounts = countOccurrences(base.map((entry) => entry.button));

  const labels = new Map<string, ItemRequestLabels>();
  for (const entry of base) {
    const collides =
      (headingCounts.get(entry.heading) ?? 0) > 1 ||
      (buttonCounts.get(entry.button) ?? 0) > 1;
    labels.set(entry.requestId, {
      heading: collides ? entry.headingWithId : entry.heading,
      button: collides ? entry.buttonWithId : entry.button,
      operation: entry.operation,
      kind: entry.kind,
      itemName: entry.itemName,
      itemId: entry.itemId,
      version: entry.version,
      reason: entry.reason,
      askedAt: entry.askedAt,
    });
  }
  return labels;
}

function renderItemSummary(
  group: PendingItemGroup,
  labels: ItemDisplayLabels,
): ViewNode {
  const versionSummary = group.versions.map((entry) => {
    const downloads = entry.downloadReasons.length;
    const loads = entry.loadReasons.length;
    return el(
      "li",
      {},
      `Version ${cleanText(entry.version)}: ${downloads} download, ${loads} load`,
    );
  });

  return el(
    "section",
    {},
    el("h3", {}, labels.heading),
    el(
      "dl",
      {},
      el("dt", {}, "Item ID"),
      el("dd", {}, labels.itemId),
      el("dt", {}, "Unanswered requests"),
      el("dd", {}, String(group.requestCount)),
      el("dt", {}, "Versions"),
      el(
        "dd",
        {},
        group.versions.map((entry) => cleanText(entry.version)).join(", "),
      ),
      el("dt", {}, "Operations"),
      el("dd", {}, `${group.downloadCount} download, ${group.loadCount} load`),
    ),
    el("ul", {}, ...versionSummary),
    actionForm(
      OPEN_PENDING_ITEM_ACTION,
      { itemId: group.itemId },
      el("button", { type: "submit" }, labels.button),
    ),
  );
}

function renderOverviewView(
  groups: readonly PendingItemGroup[],
  notice?: string | null,
): PickerView {
  const cleanNotice = cleanNoticeText(notice);
  const body: ViewNode[] = [];
  if (cleanNotice !== null) {
    body.push(el("p", {}, cleanNotice));
  }

  if (groups.length === 0) {
    body.push(
      el("p", {}, "There are no unanswered requests waiting for your review."),
    );
    return {
      title: "Pending requests by item",
      body,
      announcement: cleanNotice ?? "No unanswered requests waiting.",
    };
  }

  const labels = buildItemLabels(groups);
  const totalRequests = groups.reduce(
    (sum, group) => sum + group.requestCount,
    0,
  );
  const countText = `${groups.length} ${groups.length === 1 ? "item" : "items"} with ${totalRequests} unanswered ${totalRequests === 1 ? "request" : "requests"} waiting for review.`;

  body.push(
    el(
      "p",
      {},
      "Requests are grouped by item. Opening a group or request never approves or answers it.",
    ),
    el("h2", {}, `Items waiting for review: ${groups.length}`),
    ...groups.map((group, index) => renderItemSummary(group, labels[index]!)),
    actionForm(
      CANCEL_PENDING_REQUESTS_ACTION,
      {},
      el("button", { type: "submit" }, "Close without answering"),
    ),
  );

  return {
    title: "Pending requests by item",
    body,
    announcement:
      cleanNotice === null ? countText : `${cleanNotice} ${countText}`,
  };
}

function renderItemGroupView(
  group: PendingItemGroup,
  notice?: string | null,
): PickerView {
  const cleanNotice = cleanNoticeText(notice);
  const cleanItemId = cleanText(group.itemId);
  const requestLabels = buildItemRequestLabels(group);
  const body: ViewNode[] = [];

  if (cleanNotice !== null) {
    body.push(el("p", {}, cleanNotice));
  }

  const versionSections = group.versions.map((versionGroup) => {
    const cleanVersion = cleanText(versionGroup.version);
    const reasonItems: ViewNode[] = [];
    for (const reason of versionGroup.downloadReasons) {
      reasonItems.push(el("li", {}, `Download reason: ${cleanText(reason)}`));
    }
    for (const reason of versionGroup.loadReasons) {
      reasonItems.push(el("li", {}, `Load reason: ${cleanText(reason)}`));
    }

    const requestSections = versionGroup.requests.map((request) => {
      const labels = requestLabels.get(request.id)!;
      return el(
        "section",
        {},
        el("h4", {}, labels.heading),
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
          { itemId: group.itemId, requestId: request.id },
          el("button", { type: "submit" }, labels.button),
        ),
      );
    });

    return el(
      "section",
      {},
      el("h3", {}, `Version ${cleanVersion}`),
      el("ul", {}, ...reasonItems),
      ...requestSections,
    );
  });

  const countText = `${group.requestCount} unanswered ${group.requestCount === 1 ? "request" : "requests"} waiting for ${group.displayName} (${cleanItemId}).`;

  body.push(
    el(
      "p",
      {},
      "Select a request to reopen its review. Opening this group or a request never approves or answers it.",
    ),
    el("h2", {}, `${group.displayName} (${cleanItemId})`),
    el(
      "dl",
      {},
      el("dt", {}, "Item ID"),
      el("dd", {}, cleanItemId),
      el("dt", {}, "Unanswered requests"),
      el("dd", {}, String(group.requestCount)),
      el("dt", {}, "Versions"),
      el("dd", {}, String(group.versionCount)),
      el("dt", {}, "Operations"),
      el("dd", {}, `${group.downloadCount} download, ${group.loadCount} load`),
    ),
    ...versionSections,
    actionForm(
      RETURN_TO_PENDING_ITEMS_ACTION,
      {},
      el("button", { type: "submit" }, "Back to pending items"),
    ),
    actionForm(
      CANCEL_PENDING_REQUESTS_ACTION,
      {},
      el("button", { type: "submit" }, "Close without answering"),
    ),
  );

  return {
    title: `Pending requests: ${group.displayName}`,
    body,
    announcement:
      cleanNotice === null ? countText : `${cleanNotice} ${countText}`,
  };
}

/** Render an item-centred overview of all unanswered waiting requests. */
export function pendingRequestsByItemView(
  queue: WaitingRequestReader,
  notice?: string | null,
): PickerView {
  return renderOverviewView(groupPendingRequestsByItem(queue), notice);
}

/** Recheck the queue and render all unanswered requests for one itemId. */
export function pendingItemGroupView(
  queue: WaitingRequestReader,
  itemId: string,
  notice?: string | null,
): PendingItemViewResult {
  const groups = groupPendingRequestsByItem(queue);
  if (typeof itemId !== "string" || itemId.trim().length === 0) {
    const message =
      "Choose one item group to inspect. The list has been refreshed.";
    return {
      status: "overview",
      reason: "invalid-item",
      message,
      view: renderOverviewView(groups, message),
    };
  }

  const group = groups.find((entry) => entry.itemId === itemId);
  if (!group) {
    const message =
      "That item no longer has unanswered requests. The list has been refreshed.";
    return {
      status: "overview",
      reason: "item-missing",
      message,
      view: renderOverviewView(groups, message),
    };
  }

  return {
    status: "item",
    group,
    view: renderItemGroupView(group, notice),
  };
}

/** Recheck the queue and open one item group or cancel without answering anything. */
export function readPendingItemSelection(
  values: ActionValues,
  queue: WaitingRequestReader,
): PendingItemViewResult {
  if (!isActionValuesObject(values)) {
    const message =
      "Choose one item group to inspect. The list has been refreshed.";
    return {
      status: "overview",
      reason: "invalid-item",
      message,
      view: pendingRequestsByItemView(queue, message),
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
        view: pendingRequestsByItemView(queue, message),
      };
    }
    if (action === RETURN_TO_PENDING_ITEMS_ACTION) {
      const message = "Returned to pending items without answering.";
      return {
        status: "overview",
        reason: "invalid-item",
        message,
        view: pendingRequestsByItemView(queue, message),
      };
    }
    if (action !== OPEN_PENDING_ITEM_ACTION) {
      const message =
        "The selected action is not valid. The list has been refreshed.";
      return {
        status: "overview",
        reason: "invalid-item",
        message,
        view: pendingRequestsByItemView(queue, message),
      };
    }
  }

  const itemId = nonblankSingleValue(values, "itemId");
  if (itemId === null) {
    const message =
      "Choose one item group to inspect. The list has been refreshed.";
    return {
      status: "overview",
      reason: "invalid-item",
      message,
      view: pendingRequestsByItemView(queue, message),
    };
  }

  return pendingItemGroupView(queue, itemId);
}

/**
 * Recheck the current queue and open one specific request through the existing
 * pending review selection helper, keeping a return action for its item group.
 * Never substitutes a neighbour when a row is answered, missing, or mismatched.
 */
export function readPendingItemRequestSelection(
  values: ActionValues,
  queue: WaitingRequestReader,
): PendingItemRequestSelection {
  if (!isActionValuesObject(values)) {
    const message =
      "Choose one unanswered request to reopen. The list has been refreshed.";
    return {
      status: "overview",
      reason: "invalid-selection",
      message,
      view: pendingRequestsByItemView(queue, message),
    };
  }

  if (Object.hasOwn(values, "action")) {
    const action = nonblankSingleValue(values, "action");
    if (action === CANCEL_PENDING_REQUESTS_ACTION) {
      const cancelled = readPendingRequestSelection(values, queue);
      const message =
        cancelled.status === "cancelled"
          ? cancelled.message
          : "Closed without answering. Unanswered requests are still waiting.";
      return {
        status: "cancelled",
        message,
        view: pendingRequestsByItemView(queue, message),
      };
    }
    if (action !== OPEN_PENDING_REQUEST_ACTION) {
      const itemId = nonblankSingleValue(values, "itemId");
      const message =
        "The selected action is not valid. The view has been refreshed.";
      if (itemId !== null) {
        const group = groupPendingRequestsByItem(queue).find(
          (entry) => entry.itemId === itemId,
        );
        if (group) {
          return {
            status: "item",
            reason: "invalid-selection",
            itemId,
            message,
            group,
            view: renderItemGroupView(group, message),
          };
        }
      }
      return {
        status: "overview",
        reason: "invalid-selection",
        message,
        view: pendingRequestsByItemView(queue, message),
      };
    }
  }

  const itemId = nonblankSingleValue(values, "itemId");
  const requestId = nonblankSingleValue(values, "requestId");
  const groups = groupPendingRequestsByItem(queue);

  if (itemId === null) {
    const message =
      "Choose one item group and request to reopen. The list has been refreshed.";
    return {
      status: "overview",
      reason: "invalid-selection",
      message,
      view: renderOverviewView(groups, message),
    };
  }

  const group = groups.find((entry) => entry.itemId === itemId);
  if (requestId === null) {
    const message =
      "Choose one unanswered request to reopen. The view has been refreshed.";
    if (group) {
      return {
        status: "item",
        reason: "invalid-selection",
        itemId,
        message,
        group,
        view: renderItemGroupView(group, message),
      };
    }
    return {
      status: "overview",
      reason: "stale-or-missing",
      message,
      view: renderOverviewView(groups, message),
    };
  }

  const selection = readPendingRequestSelection(
    {
      action: [OPEN_PENDING_REQUEST_ACTION],
      requestId: [requestId],
    },
    queue,
  );

  if (selection.status === "open") {
    if (selection.request.itemId !== itemId) {
      const message =
        "That request does not belong to this item group. The view has been refreshed.";
      if (group) {
        return {
          status: "item",
          reason: "stale-or-missing",
          itemId,
          message,
          group,
          view: renderItemGroupView(group, message),
        };
      }
      return {
        status: "overview",
        reason: "stale-or-missing",
        message,
        view: renderOverviewView(groups, message),
      };
    }

    return {
      status: "open",
      itemId,
      request: selection.request,
      returnAction: Object.freeze({
        action: Object.freeze([OPEN_PENDING_ITEM_ACTION]),
        itemId: Object.freeze([itemId]),
      }),
    };
  }

  if (selection.status === "cancelled") {
    return {
      status: "cancelled",
      message: selection.message,
      view: renderOverviewView(groups, selection.message),
    };
  }

  if (group) {
    return {
      status: "item",
      reason: selection.reason,
      itemId,
      message: selection.message,
      group,
      view: renderItemGroupView(group, selection.message),
    };
  }

  return {
    status: "overview",
    reason: "stale-or-missing",
    message: selection.message,
    view: renderOverviewView(groups, selection.message),
  };
}

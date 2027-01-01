/** Read-only picker view and action router for browsing pending requests by operation. */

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
export type { WaitingRequestReader };

export const FILTER_PENDING_OPERATIONS_ACTION = "filter-pending-operations";

export type PendingOperationFilter = "all" | WaitingRequest["operation"];

export type PendingOperationCounts = {
  readonly all: number;
  readonly download: number;
  readonly load: number;
};

export type PendingOperationNavigationState = {
  readonly filter: PendingOperationFilter;
  readonly counts: PendingOperationCounts;
  readonly requests: readonly WaitingRequest[];
  readonly view: PickerView;
};

export type PendingOperationSelection =
  | {
      readonly status: "filtered";
      readonly filter: PendingOperationFilter;
      readonly counts: PendingOperationCounts;
      readonly requests: readonly WaitingRequest[];
      readonly message: string;
      readonly view: PickerView;
    }
  | {
      readonly status: "open";
      readonly request: WaitingRequest;
      readonly filter: PendingOperationFilter;
    }
  | {
      readonly status: "refreshed";
      readonly reason: "invalid-selection" | "stale-or-missing";
      readonly filter: PendingOperationFilter;
      readonly counts: PendingOperationCounts;
      readonly message: string;
      readonly view: PickerView;
    }
  | {
      readonly status: "cancelled";
      readonly filter: PendingOperationFilter;
      readonly counts: PendingOperationCounts;
      readonly message: string;
      readonly view: PickerView;
    };

const VALID_FILTERS = new Set<string>(["all", "download", "load"]);

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function isOperationFilter(value: unknown): value is PendingOperationFilter {
  return typeof value === "string" && VALID_FILTERS.has(value);
}

function normalizeFilter(value: unknown): PendingOperationFilter {
  return isOperationFilter(value) ? value : "all";
}

function operationLabel(operation: WaitingRequest["operation"]): string {
  return operation === "download" ? "Download" : "Load";
}

function filterLabel(filter: PendingOperationFilter): string {
  switch (filter) {
    case "all":
      return "All operations";
    case "download":
      return "Download";
    case "load":
      return "Load";
  }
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

function singleValue(values: ActionValues, key: string): string | null {
  if (!Object.hasOwn(values, key)) return null;
  const entry = values[key];
  if (!Array.isArray(entry) || entry.length !== 1) return null;
  const value = entry[0];
  if (typeof value !== "string" || value.trim().length === 0) return null;
  return value;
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

/** Count unanswered requests across all operations and per operation. */
export function countPendingOperations(
  requests: readonly WaitingRequest[],
): PendingOperationCounts {
  let download = 0;
  let load = 0;
  for (const request of requests) {
    if (request.status !== "waiting") continue;
    if (request.operation === "download") {
      download += 1;
    } else if (request.operation === "load") {
      load += 1;
    }
  }
  return Object.freeze({
    all: download + load,
    download,
    load,
  });
}

function selectByFilter(
  pending: readonly WaitingRequest[],
  filter: PendingOperationFilter,
): readonly WaitingRequest[] {
  if (filter === "all") return pending;
  return Object.freeze(pending.filter((entry) => entry.operation === filter));
}

/** Return unanswered requests for the chosen operation while preserving queue order. */
export function filterPendingByOperation(
  queue: WaitingRequestReader,
  filter: PendingOperationFilter = "all",
): readonly WaitingRequest[] {
  const pending = listPendingRequests(queue);
  return selectByFilter(pending, normalizeFilter(filter));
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
  id: string;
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
      id: entry.id,
    };
  });
}

function renderOperationFilterForm(
  activeFilter: PendingOperationFilter,
  counts: PendingOperationCounts,
): ViewNode {
  const options: ReadonlyArray<{
    readonly value: PendingOperationFilter;
    readonly id: string;
    readonly label: string;
  }> = [
    {
      value: "all",
      id: "pending-operation-all",
      label: `All operations (${counts.all})`,
    },
    {
      value: "download",
      id: "pending-operation-download",
      label: `Download (${counts.download})`,
    },
    {
      value: "load",
      id: "pending-operation-load",
      label: `Load (${counts.load})`,
    },
  ];

  return actionForm(
    FILTER_PENDING_OPERATIONS_ACTION,
    {},
    el(
      "fieldset",
      {},
      el("legend", {}, "Filter by operation"),
      ...options.map((option) =>
        el(
          "label",
          { for: option.id },
          el("input", {
            type: "radio",
            id: option.id,
            name: "operation",
            value: option.value,
            ...(option.value === activeFilter ? { checked: true } : {}),
          }),
          ` ${option.label}`,
        ),
      ),
      el("button", { type: "submit" }, "Show selected operation"),
    ),
  );
}

function renderRequestEntry(
  request: WaitingRequest,
  labels: RequestDisplayLabels,
  activeFilter: PendingOperationFilter,
): ViewNode {
  return el(
    "section",
    {},
    el("h3", {}, labels.heading),
    el(
      "dl",
      {},
      el("dt", {}, "Request ID"),
      el("dd", {}, labels.id),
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
      { requestId: request.id, operation: activeFilter },
      el("button", { type: "submit" }, labels.button),
    ),
  );
}

function summarizeGroup(
  filter: PendingOperationFilter,
  counts: PendingOperationCounts,
): string {
  if (counts.all === 0) {
    return "No unanswered requests waiting.";
  }
  if (filter === "all") {
    return `Showing all operations: ${counts.all} unanswered ${counts.all === 1 ? "request" : "requests"} waiting (${counts.download} download, ${counts.load} load).`;
  }
  const shown = counts[filter];
  const other = counts.all - shown;
  if (shown === 0) {
    return `No unanswered ${filter} requests waiting. ${other} other unanswered ${other === 1 ? "request is" : "requests are"} still waiting.`;
  }
  return `Showing ${filter} requests: ${shown} of ${counts.all} unanswered waiting.`;
}

function buildStateFromPending(
  pending: readonly WaitingRequest[],
  filter: PendingOperationFilter,
  notice?: string | null,
): PendingOperationNavigationState {
  const counts = countPendingOperations(pending);
  const requests = selectByFilter(pending, filter);
  const cleanNotice =
    typeof notice === "string" && notice.trim().length > 0
      ? cleanText(notice.trim())
      : null;

  const body: ViewNode[] = [];
  if (cleanNotice !== null) {
    body.push(el("p", {}, cleanNotice));
  }

  body.push(
    el(
      "p",
      {},
      "Browse unanswered requests by operation. Filtering or closing never answers, dismisses, or grants a request.",
    ),
    renderOperationFilterForm(filter, counts),
  );

  const headingLabel =
    filter === "all"
      ? `All unanswered requests: ${requests.length}`
      : `${filterLabel(filter)} unanswered requests: ${requests.length}`;
  body.push(el("h2", {}, headingLabel));

  if (counts.all === 0) {
    body.push(
      el("p", {}, "There are no unanswered requests waiting for your review."),
    );
  } else if (requests.length === 0 && filter !== "all") {
    const other = counts.all;
    body.push(
      el(
        "p",
        {},
        `No unanswered ${filter} requests are waiting. ${other} other unanswered ${other === 1 ? "request is" : "requests are"} still waiting.`,
      ),
      actionForm(
        FILTER_PENDING_OPERATIONS_ACTION,
        { operation: "all" },
        el("button", { type: "submit" }, "Show all operations"),
      ),
    );
  } else {
    const labels = buildRequestLabels(requests);
    body.push(
      ...requests.map((request, index) =>
        renderRequestEntry(request, labels[index]!, filter),
      ),
    );
  }

  if (counts.all > 0) {
    body.push(
      actionForm(
        CANCEL_PENDING_REQUESTS_ACTION,
        { operation: filter },
        el("button", { type: "submit" }, "Close without answering"),
      ),
    );
  }

  const summary = summarizeGroup(filter, counts);
  const view: PickerView = {
    title: "Pending requests by operation",
    body,
    announcement: cleanNotice === null ? summary : `${cleanNotice} ${summary}`,
  };

  return Object.freeze({
    filter,
    counts,
    requests,
    view,
  });
}

/** Build a read-only picker view over unanswered requests with operation counts and a keyboard filter. */
export function pendingReviewOperationView(
  queue: WaitingRequestReader,
  options?: {
    readonly filter?: PendingOperationFilter;
    readonly notice?: string | null;
  },
): PendingOperationNavigationState {
  const pending = listPendingRequests(queue);
  const filter = normalizeFilter(options?.filter);
  return buildStateFromPending(pending, filter, options?.notice);
}

/** Handle filter, cancel, and open-review actions without answering, dismissing, or granting any request. */
export function readPendingOperationAction(
  values: ActionValues,
  queue: WaitingRequestReader,
  currentFilter: PendingOperationFilter = "all",
): PendingOperationSelection {
  const fallbackFilter = normalizeFilter(currentFilter);
  const pending = listPendingRequests(queue);

  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    const message =
      "Choose an operation filter or one unanswered request to reopen. The list has been refreshed.";
    const state = buildStateFromPending(pending, fallbackFilter, message);
    return Object.freeze({
      status: "refreshed" as const,
      reason: "invalid-selection" as const,
      filter: state.filter,
      counts: state.counts,
      message,
      view: state.view,
    });
  }

  const hasAction = Object.hasOwn(values, "action");
  const action = hasAction ? singleValue(values, "action") : null;
  const requestedOp = Object.hasOwn(values, "operation")
    ? singleValue(values, "operation")
    : null;
  const activeFilter = isOperationFilter(requestedOp)
    ? requestedOp
    : fallbackFilter;

  if (hasAction && action === FILTER_PENDING_OPERATIONS_ACTION) {
    if (!isOperationFilter(requestedOp)) {
      const message =
        "Choose all operations, download, or load. The list has been refreshed.";
      const state = buildStateFromPending(pending, fallbackFilter, message);
      return Object.freeze({
        status: "refreshed" as const,
        reason: "invalid-selection" as const,
        filter: state.filter,
        counts: state.counts,
        message,
        view: state.view,
      });
    }
    const state = buildStateFromPending(pending, requestedOp);
    const message = summarizeGroup(requestedOp, state.counts);
    return Object.freeze({
      status: "filtered" as const,
      filter: state.filter,
      counts: state.counts,
      requests: state.requests,
      message,
      view: state.view,
    });
  }

  if (hasAction && action === CANCEL_PENDING_REQUESTS_ACTION) {
    const message =
      "Closed without answering. Unanswered requests are still waiting.";
    const state = buildStateFromPending(pending, activeFilter, message);
    return Object.freeze({
      status: "cancelled" as const,
      filter: state.filter,
      counts: state.counts,
      message,
      view: state.view,
    });
  }

  if (hasAction && action !== OPEN_PENDING_REQUEST_ACTION) {
    const message =
      "The selected action is not valid. The list has been refreshed.";
    const state = buildStateFromPending(pending, activeFilter, message);
    return Object.freeze({
      status: "refreshed" as const,
      reason: "invalid-selection" as const,
      filter: state.filter,
      counts: state.counts,
      message,
      view: state.view,
    });
  }

  const selection = readPendingRequestSelection(
    values,
    createSnapshotReader(pending),
  );
  if (selection.status === "open") {
    return Object.freeze({
      status: "open" as const,
      request: selection.request,
      filter: activeFilter,
    });
  }

  if (selection.status === "cancelled") {
    const state = buildStateFromPending(
      pending,
      activeFilter,
      selection.message,
    );
    return Object.freeze({
      status: "cancelled" as const,
      filter: state.filter,
      counts: state.counts,
      message: selection.message,
      view: state.view,
    });
  }

  const state = buildStateFromPending(pending, activeFilter, selection.message);
  return Object.freeze({
    status: "refreshed" as const,
    reason: selection.reason,
    filter: state.filter,
    counts: state.counts,
    message: selection.message,
    view: state.view,
  });
}

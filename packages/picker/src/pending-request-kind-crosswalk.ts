/** Read-only crosswalk section showing related waiting questions for the same item and version. */

import type { WaitingRequest } from "../../core/src/waiting-requests.ts";
import {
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

export { OPEN_PENDING_REQUEST_ACTION };
export type { WaitingRequestReader };

export type PendingRequestKindCrosswalkEntry = {
  readonly id: string;
  readonly itemId: string;
  readonly itemName: string;
  readonly version: string;
  readonly operation: WaitingRequest["operation"];
  readonly kind: WaitingRequest["kind"];
  readonly reason: string;
  readonly askedAt: string;
  readonly status: "waiting";
  readonly operationLabel: string;
  readonly kindLabel: string;
};

export type PendingRequestKindCrosswalk = {
  readonly current: WaitingRequest;
  readonly siblings: readonly PendingRequestKindCrosswalkEntry[];
  readonly totalForItemVersion: number;
  readonly distinctOperations: readonly WaitingRequest["operation"][];
  readonly distinctKinds: readonly WaitingRequest["kind"][];
  readonly explanation: string;
};

export type PendingRequestCrosswalkSelectionResult =
  | {
      readonly status: "open";
      readonly crosswalk: PendingRequestKindCrosswalk;
      readonly section: ViewNode;
      readonly view: PickerView;
    }
  | {
      readonly status: "refreshed";
      readonly reason: "invalid-selection" | "stale-or-missing";
      readonly message: string;
      readonly view: PickerView;
    }
  | {
      readonly status: "cancelled";
      readonly message: string;
      readonly view: PickerView;
    };

const OPERATION_ORDER: readonly WaitingRequest["operation"][] = [
  "download",
  "load",
];
const KIND_ORDER: readonly WaitingRequest["kind"][] = [
  "approval",
  "score",
  "flagged",
];

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value
    .replace(/[\r\n\u2028\u2029]+/gu, " ")
    .replace(unsafeTextPattern, "");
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

function buildExplanation(
  current: WaitingRequest,
  siblings: readonly PendingRequestKindCrosswalkEntry[],
): string {
  const currentOp = operationLabel(current.operation).toLowerCase();
  const currentKind = kindLabel(current.kind).toLowerCase();
  const itemName = cleanText(current.itemName);
  const version = cleanText(current.version);

  if (siblings.length === 0) {
    return `There are no other waiting questions for ${itemName} (${version}).`;
  }

  const count = siblings.length;
  const noun = count === 1 ? "question" : "questions";
  return `Answering this ${currentOp} ${currentKind} leaves ${count} other ${noun} waiting for ${itemName} (${version}). Each request has its own ID, operation, and request kind, so each one remains separate.`;
}

/**
 * Build a read-only crosswalk of other waiting requests matching the exact
 * itemId and version of the current request, distinguishing operation and kind.
 */
export function buildPendingRequestKindCrosswalk(
  current: WaitingRequest,
  queue: WaitingRequestReader,
): PendingRequestKindCrosswalk {
  const frozenCurrent = cloneRequest(current);
  const waiting = listPendingRequests(queue);

  const siblings: PendingRequestKindCrosswalkEntry[] = waiting
    .filter(
      (entry) =>
        entry.itemId === frozenCurrent.itemId &&
        entry.version === frozenCurrent.version &&
        entry.id !== frozenCurrent.id,
    )
    .map((entry) =>
      Object.freeze({
        id: entry.id,
        itemId: entry.itemId,
        itemName: entry.itemName,
        version: entry.version,
        operation: entry.operation,
        kind: entry.kind,
        reason: entry.reason,
        askedAt: entry.askedAt,
        status: "waiting" as const,
        operationLabel: operationLabel(entry.operation),
        kindLabel: kindLabel(entry.kind),
      }),
    );

  const operationsPresent = new Set<WaitingRequest["operation"]>();
  const kindsPresent = new Set<WaitingRequest["kind"]>();

  if (frozenCurrent.status === "waiting") {
    operationsPresent.add(frozenCurrent.operation);
    kindsPresent.add(frozenCurrent.kind);
  }
  for (const sibling of siblings) {
    operationsPresent.add(sibling.operation);
    kindsPresent.add(sibling.kind);
  }

  const distinctOperations = Object.freeze(
    OPERATION_ORDER.filter((operation) => operationsPresent.has(operation)),
  );
  const distinctKinds = Object.freeze(
    KIND_ORDER.filter((kind) => kindsPresent.has(kind)),
  );
  const totalForItemVersion =
    siblings.length + (frozenCurrent.status === "waiting" ? 1 : 0);

  return Object.freeze({
    current: frozenCurrent,
    siblings: Object.freeze(siblings),
    totalForItemVersion,
    distinctOperations,
    distinctKinds,
    explanation: buildExplanation(frozenCurrent, siblings),
  });
}

function renderSiblingEntry(entry: PendingRequestKindCrosswalkEntry): ViewNode {
  const itemName = cleanText(entry.itemName);
  const itemId = cleanText(entry.itemId);
  const version = cleanText(entry.version);
  const reason = cleanText(entry.reason);
  const askedAt = cleanText(entry.askedAt);
  const id = cleanText(entry.id);
  const opLabel = entry.operationLabel;
  const kLabel = entry.kindLabel;

  return el(
    "li",
    {},
    el("strong", {}, `${opLabel} — ${kLabel}`),
    el(
      "dl",
      {},
      el("dt", {}, "Operation"),
      el("dd", {}, opLabel),
      el("dt", {}, "Request kind"),
      el("dd", {}, kLabel),
      el("dt", {}, "Item"),
      el("dd", {}, `${itemName} (${itemId})`),
      el("dt", {}, "Version"),
      el("dd", {}, version),
      el("dt", {}, "Request ID"),
      el("dd", {}, id),
      el("dt", {}, "Status"),
      el("dd", {}, entry.status),
      el("dt", {}, "Asked at"),
      el("dd", {}, askedAt),
      el("dt", {}, "Reason"),
      el("dd", {}, reason),
    ),
    actionForm(
      OPEN_PENDING_REQUEST_ACTION,
      { requestId: entry.id },
      el(
        "button",
        { type: "submit" },
        `Inspect ${opLabel.toLowerCase()} ${kLabel.toLowerCase()} (${id})`,
      ),
    ),
  );
}

/**
 * Render a read-only section listing other waiting questions for the same
 * item and version. Never submits an answer, changes the queue, or starts a load.
 */
export function renderPendingRequestKindCrosswalkSection(
  crosswalk: PendingRequestKindCrosswalk,
  headingLevel: "h2" | "h3" = "h3",
): ViewNode {
  const children: ViewNode[] = [
    el(
      headingLevel,
      {},
      `Related waiting questions for this item and version (${crosswalk.siblings.length})`,
    ),
    el("p", {}, crosswalk.explanation),
    el(
      "p",
      {},
      "This list is read-only. Viewing or reopening a question never submits an answer, changes the queue, or initiates a load.",
    ),
  ];

  if (crosswalk.siblings.length === 0) {
    children.push(
      el(
        "p",
        {},
        "No other questions are waiting for this exact item ID and version.",
      ),
    );
  } else {
    children.push(el("ul", {}, ...crosswalk.siblings.map(renderSiblingEntry)));
  }

  return el("section", {}, ...children);
}

/**
 * Render a read-only pending request detail view that includes the crosswalk
 * section for sibling waiting requests of the same item and version.
 */
export function pendingRequestDetailWithCrosswalkView(
  current: WaitingRequest,
  queue: WaitingRequestReader,
  notice?: string | null,
): PickerView {
  const crosswalk = buildPendingRequestKindCrosswalk(current, queue);
  return renderCrosswalkDetail(crosswalk, notice).view;
}

function renderCrosswalkDetail(
  crosswalk: PendingRequestKindCrosswalk,
  notice?: string | null,
): { section: ViewNode; view: PickerView } {
  const section = renderPendingRequestKindCrosswalkSection(crosswalk);
  const itemName = cleanText(crosswalk.current.itemName);
  const itemId = cleanText(crosswalk.current.itemId);
  const version = cleanText(crosswalk.current.version);
  const opLabel = operationLabel(crosswalk.current.operation);
  const kLabel = kindLabel(crosswalk.current.kind);
  const askedAt = cleanText(crosswalk.current.askedAt);
  const reason = cleanText(crosswalk.current.reason);
  const id = cleanText(crosswalk.current.id);
  const status = cleanText(crosswalk.current.status);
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
      "Viewing these details is read-only. Opening this view never answers, approves, refuses, or loads this item.",
    ),
    el(
      "dl",
      {},
      el("dt", {}, "Request kind"),
      el("dd", {}, kLabel),
      el("dt", {}, "Operation"),
      el("dd", {}, opLabel),
      el("dt", {}, "Item"),
      el("dd", {}, `${itemName} (${itemId})`),
      el("dt", {}, "Version"),
      el("dd", {}, version),
      el("dt", {}, "Request ID"),
      el("dd", {}, id),
      el("dt", {}, "Status"),
      el("dd", {}, status),
      el("dt", {}, "Asked at"),
      el("dd", {}, askedAt),
      el("dt", {}, "Reason"),
      el("dd", {}, reason),
    ),
    section,
  );

  const summary = `Inspecting ${opLabel.toLowerCase()} ${kLabel.toLowerCase()} ${id} for ${itemName} (${version}). ${crosswalk.explanation}`;
  const view = {
    title: "Pending request details",
    body,
    announcement: cleanNotice === null ? summary : `${cleanNotice} ${summary}`,
  };
  return { section, view };
}

/**
 * Reuse readPendingRequestSelection to open a waiting request together with
 * its read-only sibling crosswalk without modifying the queue.
 */
export function readPendingRequestCrosswalkSelection(
  values: ActionValues,
  queue: WaitingRequestReader,
): PendingRequestCrosswalkSelectionResult {
  // A reader can return a new queue state on each call. Refresh once per selection.
  const requests = queue.list();
  const snapshot = { list: () => requests };
  const selection = readPendingRequestSelection(values, snapshot);
  if (selection.status !== "open") {
    return selection;
  }

  const crosswalk = buildPendingRequestKindCrosswalk(
    selection.request,
    snapshot,
  );

  return Object.freeze({
    status: "open" as const,
    crosswalk,
    ...renderCrosswalkDetail(crosswalk),
  });
}

/**
 * Read-only crosswalk for waiting questions about the same item and version.
 * Use newPendingRequestId when issuing questions. A reader alone cannot tell
 * two identical records apart if the producer reuses the same ID.
 */

import type { WaitingRequest } from "../../core/src/waiting-requests.ts";
import {
  CANCEL_PENDING_REQUESTS_ACTION,
  OPEN_PENDING_REQUEST_ACTION,
  listPendingRequests,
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
  type ViewNode,
} from "./picker-view.ts";

export { OPEN_PENDING_REQUEST_ACTION };
export type { WaitingRequestReader };

// Only the Node built-ins needed here, without requiring ambient Node types.
declare const process: {
  getBuiltinModule(name: "node:crypto"): {
    randomUUID(): string;
    hash(algorithm: "sha256", text: string, encoding: "hex"): string;
  };
  getBuiltinModule(name: "node:url"): {
    URLSearchParams: new (fields: Record<string, string>) => {
      toString(): string;
    };
  };
};
const { randomUUID, hash } = process.getBuiltinModule("node:crypto");
const { URLSearchParams } = process.getBuiltinModule("node:url");

// The queue calls newId only when inserting a question and persists that ID
// in its snapshot. Reserve this namespace for IDs issued by this callback.
const issuedQuestionId =
  /^question:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

/**
 * Pass as newId to createWaitingRequests, including when reopening snapshots.
 * Answered IDs disappear from snapshots, so a per-queue counter can repeat.
 */
export function newPendingRequestId(): string {
  return `question:${randomUUID()}`;
}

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
    .replace(/[\t-\r\u001c-\u001f\u0085\u2028\u2029]+/gu, " ")
    .replace(unsafeTextPattern, "");
}

function escapeCodeUnits(character: string): string {
  // JSON uses one Unicode escape per UTF-16 code unit.
  let escaped = "";
  for (let i = 0; i < character.length; i++) {
    escaped += `\\u${character.charCodeAt(i).toString(16).padStart(4, "0")}`;
  }
  return escaped;
}

function identifierJson(value: string, asciiOnly = false): string {
  // Also escape invisible characters and spaces that HTML would collapse.
  const json = JSON.stringify(value).replace(
    /[\p{Cc}\p{Cf}\p{Z}\p{Default_Ignorable_Code_Point}]/gu,
    escapeCodeUnits,
  );
  // Check after escaping. A combining mark can attach to the n in a
  // newline escape even when the original ID was already in NFC.
  return !asciiOnly && json === json.normalize("NFC")
    ? json
    : json.replace(/[^\x00-\x7f]/gu, escapeCodeUnits);
}

function isUnanswered(request: WaitingRequest): boolean {
  return request.status === "waiting" && request.answeredAt === null;
}

function waitingSnapshot(
  queue: WaitingRequestReader,
): readonly WaitingRequest[] {
  return listPendingRequests(queue).filter(isUnanswered);
}

function requestKey(
  request: WaitingRequest | PendingRequestKindCrosswalkEntry,
): string {
  const fields = [
    request.id,
    request.itemId,
    request.version,
    request.operation,
    request.kind,
    request.askedAt,
  ];
  // A legacy ID and clock can both repeat. Without a creation ID we cannot
  // distinguish an edit from a new question, so refresh on any text change.
  if (!issuedQuestionId.test(request.id)) {
    fields.push(request.itemName, request.reason);
  }
  // Compare the original strings without copying long reasons into the POST.
  return hash("sha256", JSON.stringify(fields), "hex");
}

// Direction isolation still reorders digits within a label. Cover RTL script
// ranges, including presentation forms and supplementary characters.
const rtlText =
  /[\u0590-\u08ff\u200f\ufb1d-\ufdff\ufe70-\ufeff\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;

function displayIdentifier(value: string): string {
  return identifierJson(value, rtlText.test(value)).slice(1, -1);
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

function buildExplanation(
  current: WaitingRequest,
  siblings: readonly PendingRequestKindCrosswalkEntry[],
): string {
  const currentOp = operationLabel(current.operation).toLowerCase();
  const currentKind = kindLabel(current.kind).toLowerCase();
  const itemName = cleanText(current.itemName);
  const version = displayIdentifier(current.version);

  if (siblings.length === 0) {
    return `There are no other waiting questions for ${itemName} (${version}).`;
  }

  const count = siblings.length;
  const noun = count === 1 ? "question" : "questions";
  return `Answering this ${currentOp} ${currentKind} leaves ${count} other ${noun} waiting for ${itemName} (${version}). Each request has its own ID, operation, and request kind, so each one remains separate.`;
}

/**
 * Resolve the saved request against the same waiting list used for its siblings.
 * Return null if the request was answered, is missing or its ID was reused.
 */
export function buildPendingRequestKindCrosswalk(
  current: WaitingRequest,
  queue: WaitingRequestReader,
): PendingRequestKindCrosswalk | null {
  if (!isUnanswered(current)) return null;
  const waiting = waitingSnapshot(queue);
  const match = waiting.find((entry) => entry.id === current.id);
  if (!match || requestKey(match) !== requestKey(current)) return null;
  return buildCrosswalkFromWaiting(match, waiting);
}

function buildCrosswalkFromWaiting(
  current: WaitingRequest,
  waiting: readonly WaitingRequest[],
): PendingRequestKindCrosswalk {
  const siblings: PendingRequestKindCrosswalkEntry[] = waiting
    .filter(
      (entry) =>
        entry.itemId === current.itemId &&
        entry.version === current.version &&
        entry.id !== current.id,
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

  const operationsPresent = new Set([current.operation]);
  const kindsPresent = new Set([current.kind]);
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

  return Object.freeze({
    current,
    siblings: Object.freeze(siblings),
    totalForItemVersion: siblings.length + 1,
    distinctOperations,
    distinctKinds,
    explanation: buildExplanation(current, siblings),
  });
}

// Keep the field lossless through HTML parsing, NFC normalization and FormData.
// A separate field keeps literal JSON-looking IDs distinct.
function requestIdField(id: string): Record<string, string> {
  return /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(id) ||
    id !== id.normalize("NFC")
    ? { requestIdJson: identifierJson(id) }
    : { requestId: id };
}

function requestFields(
  entry: PendingRequestKindCrosswalkEntry | WaitingRequest,
): Record<string, string> {
  const key = requestKey(entry);
  const fields = { ...requestIdField(entry.id), requestKey: key };
  // Match the picker's POST, including the action and any JSON or percent
  // escapes. URLSearchParams emits ASCII, so its length is the byte count.
  const body = new URLSearchParams({
    action: OPEN_PENDING_REQUEST_ACTION,
    ...fields,
  });
  return body.toString().length <= 64 * 1024 ? fields : { requestRef: key };
}

function singleValue(values: ActionValues, name: string): string | undefined {
  const field = Object.hasOwn(values, name) ? values[name] : undefined;
  return Array.isArray(field) &&
    field.length === 1 &&
    typeof field[0] === "string"
    ? field[0]
    : undefined;
}

function decodeSelection(values: ActionValues): ActionValues {
  if (
    values == null ||
    Array.isArray(values) ||
    !Object.hasOwn(values, "requestIdJson")
  ) {
    return values;
  }

  const encoded = singleValue(values, "requestIdJson");
  // Leave the ID empty for the shared selector to reject ambiguous or malformed input.
  const requestId: string[] = [];
  if (!Object.hasOwn(values, "requestId") && encoded !== undefined) {
    try {
      const id: unknown = JSON.parse(encoded);
      if (typeof id === "string") requestId.push(id);
    } catch {
      // Invalid JSON is an invalid selection.
    }
  }
  return { ...values, requestId };
}

function renderWaitingEntry(
  entry: PendingRequestKindCrosswalkEntry | WaitingRequest,
  context: "sibling" | "list",
): ViewNode {
  const itemName = cleanText(entry.itemName);
  const itemId = displayIdentifier(entry.itemId);
  const version = displayIdentifier(entry.version);
  const reason = cleanText(entry.reason);
  const askedAt = cleanText(entry.askedAt);
  const id = displayIdentifier(entry.id);
  const opLabel = operationLabel(entry.operation);
  const kLabel = kindLabel(entry.kind);
  const question = `${opLabel.toLowerCase()} ${kLabel.toLowerCase()}`;
  const inList = context === "list";

  return el(
    inList ? "section" : "li",
    {},
    inList
      ? el(
          "h3",
          {},
          `${opLabel} ${kLabel.toLowerCase()}: ${itemName} (${version}, ${id})`,
        )
      : el("strong", {}, `${opLabel} — ${kLabel}`),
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
      requestFields(entry),
      el(
        "button",
        { type: "submit" },
        inList
          ? `Open review for ${question} of ${itemName} ${version} (${id})`
          : `Inspect ${question} (${id})`,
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
    children.push(
      el(
        "ul",
        {},
        ...crosswalk.siblings.map((entry) =>
          renderWaitingEntry(entry, "sibling"),
        ),
      ),
    );
  }

  return el("section", {}, ...children);
}

/**
 * Render a read-only pending request detail view that includes the crosswalk
 * section, or the refreshed list if the request is no longer waiting.
 */
export function pendingRequestDetailWithCrosswalkView(
  current: WaitingRequest,
  queue: WaitingRequestReader,
  notice?: string | null,
): PickerView {
  if (!isUnanswered(current)) {
    const waiting = waitingSnapshot(queue);
    return refreshedWaitingView(
      waiting,
      "That request is no longer waiting for review. The list has been refreshed.",
    );
  }

  return readPendingRequestCrosswalkSelection(
    { requestId: [current.id], requestKey: [requestKey(current)] },
    queue,
    notice,
  ).view;
}

function renderCrosswalkDetail(
  crosswalk: PendingRequestKindCrosswalk,
  notice?: string | null,
): { section: ViewNode; view: PickerView } {
  const section = renderPendingRequestKindCrosswalkSection(crosswalk);
  const itemName = cleanText(crosswalk.current.itemName);
  const itemId = displayIdentifier(crosswalk.current.itemId);
  const version = displayIdentifier(crosswalk.current.version);
  const opLabel = operationLabel(crosswalk.current.operation);
  const kLabel = kindLabel(crosswalk.current.kind);
  const askedAt = cleanText(crosswalk.current.askedAt);
  const reason = cleanText(crosswalk.current.reason);
  const id = displayIdentifier(crosswalk.current.id);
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

function selectRequest(
  values: ActionValues,
  waiting: readonly WaitingRequest[],
): PendingRequestSelection {
  const snapshot = { list: () => waiting };
  if (values != null && Object.hasOwn(values, "requestRef")) {
    const ref = singleValue(values, "requestRef");
    if (
      Array.isArray(values) ||
      !Object.hasOwn(values, "action") ||
      Object.hasOwn(values, "requestId") ||
      Object.hasOwn(values, "requestIdJson") ||
      Object.hasOwn(values, "requestKey") ||
      !ref
    ) {
      return readPendingRequestSelection({}, snapshot);
    }
    // Resolve only a unique reference, then apply the same action, ID and
    // identity checks as for a full form against this same snapshot.
    const matches = waiting.filter((entry) => requestKey(entry) === ref);
    if (matches.length !== 1) return changedSelection(snapshot);
    values = {
      action: values.action,
      requestId: [matches[0].id],
      requestKey: [ref],
    };
  }

  const selection = readPendingRequestSelection(
    decodeSelection(values),
    snapshot,
  );
  if (selection.status !== "open") return selection;

  // Only a fresh, actionless ID lookup has no prior request to check.
  if (!Object.hasOwn(values, "requestKey") && !Object.hasOwn(values, "action"))
    return selection;
  const key = singleValue(values, "requestKey");
  if (key === undefined) {
    return readPendingRequestSelection({}, snapshot);
  }
  if (key === requestKey(selection.request)) return selection;
  return changedSelection(snapshot);
}

function changedSelection(
  snapshot: WaitingRequestReader,
): PendingRequestSelection {
  const message = "That request has changed. The list has been refreshed.";
  return {
    status: "refreshed",
    reason: "stale-or-missing",
    message,
    view: pendingRequestReviewView(snapshot, message),
  };
}

function refreshedWaitingView(
  waiting: readonly WaitingRequest[],
  message: string,
): PickerView {
  if (waiting.length === 0) {
    return {
      title: "Pending requests",
      body: [
        el("p", {}, message),
        el(
          "p",
          {},
          "There are no unanswered requests waiting for your review.",
        ),
      ],
      announcement: message,
    };
  }

  const countText = `${waiting.length} unanswered ${waiting.length === 1 ? "request" : "requests"} waiting for review.`;
  return {
    title: "Pending requests",
    body: [
      el("p", {}, message),
      el(
        "p",
        {},
        "Select a request to reopen its review. Opening this list or a request never approves or answers it.",
      ),
      el("h2", {}, `Unanswered requests: ${waiting.length}`),
      ...waiting.map((entry) => renderWaitingEntry(entry, "list")),
      actionForm(
        CANCEL_PENDING_REQUESTS_ACTION,
        {},
        el("button", { type: "submit" }, "Close without answering"),
      ),
    ],
    announcement: `${message} ${countText}`,
  };
}

/**
 * Look up a current ID without an action, or recheck a saved selection using
 * the request key submitted by the Inspect and list forms. Never answer it.
 */
export function readPendingRequestCrosswalkSelection(
  values: ActionValues,
  queue: WaitingRequestReader,
  notice?: string | null,
): PendingRequestCrosswalkSelectionResult {
  // A reader can return a new queue state on each call. Refresh once per selection.
  const waiting = waitingSnapshot(queue);
  const selection = selectRequest(values, waiting);
  if (selection.status !== "open") {
    if (waiting.length === 0) return selection;
    return {
      ...selection,
      view: refreshedWaitingView(waiting, selection.message),
    };
  }

  const crosswalk = buildCrosswalkFromWaiting(selection.request, waiting);

  return Object.freeze({
    status: "open" as const,
    crosswalk,
    ...renderCrosswalkDetail(crosswalk, notice),
  });
}

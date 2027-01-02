/** Read-only return-position recovery wrapper around pending request selection helpers. */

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
  type AsyncWaitingRequestReader,
  type PendingSelectionReturnResult,
} from "./pending-selection-return.ts";
import type { ActionValues, PickerView, ViewNode } from "./picker-view.ts";

export {
  BACK_TO_PENDING_REQUESTS_ACTION,
  CANCEL_PENDING_REQUESTS_ACTION,
  OPEN_PENDING_REQUEST_ACTION,
  RETRY_PENDING_REQUESTS_ACTION,
};
export type { AsyncWaitingRequestReader };

export type RememberedPendingPlace = {
  readonly requestId: string;
  readonly itemId: string;
  readonly itemName: string;
  readonly version: string;
  readonly operation: WaitingRequest["operation"];
  readonly kind: WaitingRequest["kind"];
  readonly askedAt: string;
  readonly index: number;
  /** Preceding waiting request IDs at open time, ordered nearest-first. */
  readonly beforeIds: readonly string[];
  /** Following waiting request IDs at open time, ordered nearest-first. */
  readonly afterIds: readonly string[];
  /** Full sorted waiting request ID order when details were opened. */
  readonly snapshotWaitingIds: readonly string[];
};

export type PendingReviewRecoveryReason =
  "none" | "still-waiting" | "selected-missing" | "empty-queue";

export type PendingReviewRecoveryInfo = {
  readonly recoveryReason: PendingReviewRecoveryReason;
  readonly removedRequestId: string | null;
  readonly selectedStillWaiting: boolean;
  readonly focusSuggestionId: string | null;
  readonly place: RememberedPendingPlace | null;
};

export type PendingReviewPositionRecoveryResult = PendingSelectionReturnResult &
  PendingReviewRecoveryInfo;

export type PendingReviewPositionRecoveryController = {
  open(notice?: string | null): Promise<PendingReviewPositionRecoveryResult>;
  select(values: ActionValues): Promise<PendingReviewPositionRecoveryResult>;
  returnToList(
    notice?: string | null,
  ): Promise<PendingReviewPositionRecoveryResult>;
  place(): RememberedPendingPlace | null;
};

type SnapshotOutcome =
  | { readonly ok: true; readonly entries: readonly WaitingRequest[] }
  | { readonly ok: false; readonly error: unknown };

type RecoveryDecision = {
  readonly recoveryReason: PendingReviewRecoveryReason;
  readonly removedRequestId: string | null;
  readonly selectedStillWaiting: boolean;
  readonly focusSuggestionId: string | null;
  readonly message: string;
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function isAction(values: ActionValues, expected: string): boolean {
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    return false;
  }
  if (!Object.hasOwn(values, "action")) return false;
  const action = values.action;
  return Array.isArray(action) && action.length === 1 && action[0] === expected;
}

function cloneActionValues(values: ActionValues): ActionValues {
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    return values;
  }
  const copy: Record<string, readonly string[]> = Object.create(null);
  for (const key of Object.keys(values)) {
    const entry = values[key];
    copy[key] = Array.isArray(entry) ? Object.freeze([...entry]) : entry;
  }
  return Object.freeze(copy);
}

function cloneEntries(
  entries: readonly WaitingRequest[],
): readonly WaitingRequest[] {
  if (!Array.isArray(entries)) {
    throw new TypeError("Waiting request list must be an array");
  }
  return Object.freeze(
    entries.map((entry) => {
      if (
        entry === null ||
        typeof entry !== "object" ||
        Array.isArray(entry) ||
        (Object.getPrototypeOf(entry) !== Object.prototype &&
          Object.getPrototypeOf(entry) !== null)
      ) {
        throw new TypeError("Waiting request entry must be an object");
      }
      return Object.freeze({ ...entry });
    }),
  );
}

function copyPlace(
  place: RememberedPendingPlace | null,
): RememberedPendingPlace | null {
  if (place === null) return null;
  return Object.freeze({
    ...place,
    beforeIds: Object.freeze([...place.beforeIds]),
    afterIds: Object.freeze([...place.afterIds]),
    snapshotWaitingIds: Object.freeze([...place.snapshotWaitingIds]),
  });
}

function emptyRecovery(
  place: RememberedPendingPlace | null,
): PendingReviewRecoveryInfo {
  return {
    recoveryReason: "none",
    removedRequestId: null,
    selectedStillWaiting: false,
    focusSuggestionId: null,
    place: copyPlace(place),
  };
}

function formatRequestLabel(request: {
  readonly itemName: string;
  readonly version: string;
  readonly id?: string;
  readonly requestId?: string;
}): string {
  const itemName = cleanText(request.itemName);
  const version = cleanText(request.version);
  const id = cleanText(request.id ?? request.requestId ?? "");
  return `${itemName} (${version}, ${id})`;
}

function capturePlace(
  waiting: readonly WaitingRequest[],
  request: WaitingRequest,
): RememberedPendingPlace {
  const index = waiting.findIndex((entry) => entry.id === request.id);
  const safeIndex = index >= 0 ? index : 0;
  const beforeIds = waiting
    .slice(0, safeIndex)
    .reverse()
    .map((entry) => entry.id);
  const afterIds = waiting.slice(safeIndex + 1).map((entry) => entry.id);
  return Object.freeze({
    requestId: request.id,
    itemId: request.itemId,
    itemName: request.itemName,
    version: request.version,
    operation: request.operation,
    kind: request.kind,
    askedAt: request.askedAt,
    index: safeIndex,
    beforeIds: Object.freeze(beforeIds),
    afterIds: Object.freeze(afterIds),
    snapshotWaitingIds: Object.freeze(waiting.map((entry) => entry.id)),
  });
}

function resolveRecovery(
  waiting: readonly WaitingRequest[],
  remembered: RememberedPendingPlace,
): RecoveryDecision {
  const rememberedLabel = formatRequestLabel(remembered);

  if (waiting.length === 0) {
    return {
      recoveryReason: "empty-queue",
      removedRequestId: remembered.requestId,
      selectedStillWaiting: false,
      focusSuggestionId: null,
      message: `The earlier request for ${rememberedLabel} is no longer waiting. No unanswered requests remain.`,
    };
  }

  const waitingById = new Map(waiting.map((entry) => [entry.id, entry]));
  if (waitingById.has(remembered.requestId)) {
    return {
      recoveryReason: "still-waiting",
      removedRequestId: null,
      selectedStillWaiting: true,
      focusSuggestionId: remembered.requestId,
      message: `Returned to pending requests without answering. Your earlier request for ${rememberedLabel} is still waiting.`,
    };
  }

  const nextNeighborId = remembered.afterIds.find((id) => waitingById.has(id));
  const prevNeighborId = remembered.beforeIds.find((id) => waitingById.has(id));
  const targetId = nextNeighborId ?? prevNeighborId ?? waiting[0]!.id;
  const target = waitingById.get(targetId)!;
  const targetLabel = formatRequestLabel(target);

  return {
    recoveryReason: "selected-missing",
    removedRequestId: remembered.requestId,
    selectedStillWaiting: false,
    focusSuggestionId: targetId,
    message: `The earlier request for ${rememberedLabel} is no longer waiting and was not opened or answered automatically. Focus suggestion: ${targetLabel}.`,
  };
}

function formTargetsRequest(node: ViewNode, requestId: string): boolean {
  if (typeof node === "string" || node.tag !== "form") return false;
  return node.children.some(
    (child) =>
      typeof child !== "string" &&
      child.tag === "input" &&
      child.attrs.type === "hidden" &&
      child.attrs.name === "requestId" &&
      child.attrs.value === requestId,
  );
}

function markButtonAsSuggested(node: ViewNode): ViewNode {
  if (typeof node === "string") return node;
  if (node.tag === "button") {
    return {
      ...node,
      attrs: {
        ...node.attrs,
        "aria-current": "true",
        "data-focus-suggestion": "true",
      },
    };
  }
  return {
    ...node,
    children: node.children.map(markButtonAsSuggested),
  };
}

function annotateFocusSuggestion(
  view: PickerView,
  requestId: string | null,
): PickerView {
  if (requestId === null) return view;
  const body = view.body.map((node) => {
    if (typeof node === "string" || node.tag !== "section") return node;
    if (!node.children.some((child) => formTargetsRequest(child, requestId))) {
      return node;
    }
    return {
      ...node,
      children: node.children.map((child) =>
        formTargetsRequest(child, requestId)
          ? markButtonAsSuggested(child)
          : child,
      ),
    };
  });
  return {
    ...view,
    body,
  };
}

function combineNotice(
  callerNotice: string | null | undefined,
  recoveryMessage: string,
): string {
  if (typeof callerNotice === "string" && callerNotice.trim().length > 0) {
    return `${cleanText(callerNotice.trim())} ${recoveryMessage}`;
  }
  return recoveryMessage;
}

async function readOnce(
  queue: AsyncWaitingRequestReader,
): Promise<SnapshotOutcome> {
  try {
    const entries = cloneEntries(await queue.list());
    return { ok: true, entries };
  } catch (error) {
    return { ok: false, error };
  }
}

function createSingleReadController(outcome: SnapshotOutcome) {
  const reader: AsyncWaitingRequestReader = {
    async list(): Promise<readonly WaitingRequest[]> {
      if (!outcome.ok) throw outcome.error;
      return outcome.entries;
    },
  };
  return createPendingSelectionReturn(reader);
}

function createSyncReader(
  entries: readonly WaitingRequest[],
): WaitingRequestReader {
  return {
    list(): readonly WaitingRequest[] {
      return entries;
    },
  };
}

/**
 * Wrap createPendingSelectionReturn with read-only return-position recovery.
 * Remembers the opened waiting request and its neighboring IDs, and on return
 * suggests a surviving neighbor if the earlier request disappeared without
 * automatically opening or answering any replacement.
 */
export function createPendingReviewPositionRecovery(
  queue: AsyncWaitingRequestReader,
): PendingReviewPositionRecoveryController {
  if (
    queue === null ||
    typeof queue !== "object" ||
    typeof queue.list !== "function"
  ) {
    throw new TypeError("queue.list must be a function");
  }

  let rememberedPlace: RememberedPendingPlace | null = null;

  async function returnWithRecovery(
    notice?: string | null,
  ): Promise<PendingReviewPositionRecoveryResult> {
    const outcome = await readOnce(queue);
    const controller = createSingleReadController(outcome);
    const base = await controller.returnToList(notice);

    if (base.status === "unavailable") {
      return {
        ...base,
        ...emptyRecovery(rememberedPlace),
      };
    }

    if (rememberedPlace === null || !outcome.ok) {
      return {
        ...base,
        ...emptyRecovery(rememberedPlace),
      };
    }

    const syncReader = createSyncReader(outcome.entries);
    const waiting = listPendingRequests(syncReader);
    const decision = resolveRecovery(waiting, rememberedPlace);
    rememberedPlace = null;

    const combined = combineNotice(notice, decision.message);
    const view = annotateFocusSuggestion(
      pendingRequestReviewView(syncReader, combined),
      decision.focusSuggestionId,
    );

    return {
      status: "list",
      view,
      recoveryReason: decision.recoveryReason,
      removedRequestId: decision.removedRequestId,
      selectedStillWaiting: decision.selectedStillWaiting,
      focusSuggestionId: decision.focusSuggestionId,
      place: null,
    };
  }

  return {
    place(): RememberedPendingPlace | null {
      return copyPlace(rememberedPlace);
    },

    async open(
      notice?: string | null,
    ): Promise<PendingReviewPositionRecoveryResult> {
      const outcome = await readOnce(queue);
      const controller = createSingleReadController(outcome);
      const base = await controller.open(notice);
      return {
        ...base,
        ...emptyRecovery(rememberedPlace),
      };
    },

    returnToList(
      notice?: string | null,
    ): Promise<PendingReviewPositionRecoveryResult> {
      return returnWithRecovery(notice);
    },

    async select(
      values: ActionValues,
    ): Promise<PendingReviewPositionRecoveryResult> {
      const submitted = cloneActionValues(values);

      if (isAction(submitted, BACK_TO_PENDING_REQUESTS_ACTION)) {
        return returnWithRecovery();
      }

      if (
        isAction(submitted, RETRY_PENDING_REQUESTS_ACTION) &&
        rememberedPlace !== null
      ) {
        return returnWithRecovery();
      }

      const outcome = await readOnce(queue);
      const controller = createSingleReadController(outcome);
      const base = await controller.select(submitted);

      if (base.status === "detail" && outcome.ok) {
        const waiting = listPendingRequests(createSyncReader(outcome.entries));
        rememberedPlace = capturePlace(waiting, base.request);
        return {
          ...base,
          ...emptyRecovery(rememberedPlace),
        };
      }

      if (base.status === "cancelled") {
        rememberedPlace = null;
        return {
          ...base,
          ...emptyRecovery(null),
        };
      }

      return {
        ...base,
        ...emptyRecovery(rememberedPlace),
      };
    },
  };
}

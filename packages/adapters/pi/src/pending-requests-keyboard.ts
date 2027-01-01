import type { WaitingRequest } from "../../../core/src/waiting-requests.ts";
import {
  CANCEL_PENDING_REQUESTS_ACTION,
  OPEN_PENDING_REQUEST_ACTION,
  listPendingRequests,
  readPendingRequestSelection,
  type WaitingRequestReader,
} from "../../../picker/src/pending-request-review.ts";
import {
  createScreen,
  type ScreenAction,
  type ScreenEvent,
  type ScreenRow,
  type ScreenView,
} from "./screen.ts";

export type PendingRequestsKeyboardEvent =
  | { type: "open"; request: WaitingRequest }
  | {
      type: "refreshed";
      reason: "invalid-selection" | "stale-or-missing";
      message: string;
    }
  | { type: "closed"; message: string };

export type PendingRequestsKeyboard = {
  render(width: number): string[];
  handleInput(data: string): void;
  refresh(notice?: string | null): void;
  requests(): readonly WaitingRequest[];
};

// A restored queue can reuse an ID for a different request.
function requestRowId(request: WaitingRequest): string {
  return JSON.stringify([
    request.id,
    request.kind,
    request.itemId,
    request.version,
    request.operation,
  ]);
}

function operationLabel(operation: WaitingRequest["operation"]): string {
  return operation === "download" ? "Download" : "Load";
}

function buildView(
  requests: readonly WaitingRequest[],
  notice?: string | null,
): ScreenView {
  const notices = [
    `Unanswered requests: ${requests.length}`,
    "Opening a request or closing this list never approves, declines, or resumes a load.",
  ];
  if (typeof notice === "string" && notice.trim().length > 0) {
    notices.push(notice.trim());
  }
  if (requests.length === 0) {
    notices.push("There are no unanswered requests waiting for your review.");
  }

  const rows: ScreenRow[] = requests.map((request) => ({
    id: requestRowId(request),
    text: `${operationLabel(request.operation)}: ${request.itemName} (${request.itemId}) ${request.version}`,
    detail: `Reason: ${request.reason} | ${request.id}`,
    selected: false,
  }));

  const actions: ScreenAction[] = [
    {
      id: OPEN_PENDING_REQUEST_ACTION,
      label: "Open request",
      enabled: rows.length > 0,
      confirm: false,
    },
    {
      id: CANCEL_PENDING_REQUESTS_ACTION,
      label: "Close without answering",
      enabled: true,
      confirm: false,
    },
  ];

  return {
    title: "Pending requests",
    query: "",
    notices,
    rows,
    actions,
  };
}

export function createPendingRequestsKeyboard(
  reader: WaitingRequestReader,
  emit: (event: PendingRequestsKeyboardEvent) => void,
): PendingRequestsKeyboard {
  let current = listPendingRequests(reader);

  const screen = createScreen(buildView(current), (event: ScreenEvent) => {
    if (event.type !== "close" && event.type !== "action") return;
    const action =
      event.type === "close" ? CANCEL_PENDING_REQUESTS_ACTION : event.actionId;
    const values: Record<string, readonly string[]> = { action: [action] };
    if (event.type === "action" && action === OPEN_PENDING_REQUEST_ACTION) {
      const displayed = current.find(
        (request) => requestRowId(request) === event.rowId,
      );
      if (displayed) values.requestId = [displayed.id];
    }

    const snapshot = listPendingRequests(reader);
    const result = readPendingRequestSelection(values, {
      list: () => snapshot,
    });
    current = snapshot;

    if (result.status === "open") {
      if (
        event.type !== "action" ||
        requestRowId(result.request) !== event.rowId
      ) {
        const message =
          "The selected request has changed. The list has been refreshed.";
        screen.update(buildView(current, message));
        emit({ type: "refreshed", reason: "stale-or-missing", message });
        return;
      }
      screen.update(buildView(current));
      emit({ type: "open", request: result.request });
      return;
    }

    screen.update(buildView(current, result.message));
    if (result.status === "cancelled") {
      emit({ type: "closed", message: result.message });
    } else {
      emit({
        type: "refreshed",
        reason: result.reason,
        message: result.message,
      });
    }
  });

  return {
    render(width: number): string[] {
      return screen.render(width);
    },
    handleInput(data: string): void {
      screen.handleInput(data);
    },
    refresh(notice?: string | null): void {
      current = listPendingRequests(reader);
      screen.update(buildView(current, notice));
    },
    requests(): readonly WaitingRequest[] {
      return current;
    },
  };
}

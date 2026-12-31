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

const REQUEST_ROW_PREFIX = "pending-request:";

function requestRowId(id: string): string {
  return `${REQUEST_ROW_PREFIX}${id}`;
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
    id: requestRowId(request.id),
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

  function updateFromReader(notice?: string | null): void {
    current = listPendingRequests(reader);
    screen.update(buildView(current, notice));
  }

  function handleClose(): void {
    const result = readPendingRequestSelection(
      { action: [CANCEL_PENDING_REQUESTS_ACTION] },
      reader,
    );
    if (result.status !== "cancelled") return;
    current = listPendingRequests(reader);
    screen.update(buildView(current, result.message));
    emit({ type: "closed", message: result.message });
  }

  const screen = createScreen(buildView(current), (event: ScreenEvent) => {
    if (event.type === "close") {
      handleClose();
      return;
    }
    if (event.type !== "action") return;

    if (event.actionId === CANCEL_PENDING_REQUESTS_ACTION) {
      handleClose();
      return;
    }
    if (event.actionId !== OPEN_PENDING_REQUEST_ACTION) return;

    const requestId =
      event.rowId !== null && event.rowId.startsWith(REQUEST_ROW_PREFIX)
        ? event.rowId.slice(REQUEST_ROW_PREFIX.length)
        : null;
    const values: Record<string, readonly string[]> =
      requestId === null
        ? { action: [OPEN_PENDING_REQUEST_ACTION] }
        : { action: [OPEN_PENDING_REQUEST_ACTION], requestId: [requestId] };
    const result = readPendingRequestSelection(values, reader);

    if (result.status === "open") {
      current = listPendingRequests(reader);
      screen.update(buildView(current));
      emit({ type: "open", request: result.request });
      return;
    }
    if (result.status === "refreshed") {
      updateFromReader(result.message);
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
      updateFromReader(notice);
    },
    requests(): readonly WaitingRequest[] {
      return current;
    },
  };
}

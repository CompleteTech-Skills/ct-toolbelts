import type { WaitingRequest } from "../../../core/src/waiting-requests.ts";
import {
  createScreen,
  type ScreenAction,
  type ScreenEvent,
  type ScreenRow,
  type ScreenView,
} from "./screen.ts";

export type PendingReviewTerminalInboxIntent =
  { type: "open"; requestId: string } | { type: "back" } | { type: "close" };

export type PendingReviewTerminalInbox = {
  render(width: number): string[];
  handleInput(data: string): void;
  refresh(snapshot: readonly WaitingRequest[]): void;
  snapshot(): readonly WaitingRequest[];
};

const REQUEST_ROW_PREFIX = "pending-request:";
const OPEN_ACTION = "open-request";
const BACK_ACTION = "back-to-requests";

function cloneSnapshot(snapshot: readonly WaitingRequest[]): WaitingRequest[] {
  if (!Array.isArray(snapshot)) {
    throw new TypeError("Pending request snapshot must be an array");
  }
  const ids = new Set<string>();
  const requests: WaitingRequest[] = [];
  for (const request of snapshot) {
    if (
      typeof request !== "object" ||
      request === null ||
      typeof request.id !== "string" ||
      request.id.trim() === ""
    ) {
      throw new TypeError("Pending request must have an id");
    }
    if (ids.has(request.id)) {
      throw new RangeError(`Duplicate pending request id: ${request.id}`);
    }
    ids.add(request.id);
    if (request.status === "waiting" && request.answeredAt === null) {
      requests.push(Object.freeze({ ...request }));
    }
  }
  return requests;
}

function requestRowId(id: string): string {
  return `${REQUEST_ROW_PREFIX}${id}`;
}

function listView(
  requests: readonly WaitingRequest[],
  notice?: string,
): ScreenView {
  const rows: ScreenRow[] = requests.map((request) => ({
    id: requestRowId(request.id),
    text: `${request.operation === "download" ? "Download" : "Load"}: ${request.itemName}`,
    detail: `version ${request.version} | ${request.id}`,
    selected: false,
  }));
  const actions: ScreenAction[] = [
    {
      id: OPEN_ACTION,
      label: "Inspect request",
      enabled: rows.length > 0,
      confirm: false,
    },
  ];
  const notices = [`Unanswered requests: ${requests.length}`];
  if (requests.length === 0) notices.push("No pending requests.");
  if (notice !== undefined) notices.push(notice);
  return { title: "Pending requests", query: "", notices, rows, actions };
}

function detailView(request: WaitingRequest): ScreenView {
  return {
    title: "Pending request",
    query: "",
    notices: [`Request ${request.id}`],
    rows: [
      {
        id: "detail:operation",
        text: `Operation: ${request.operation}`,
        selected: false,
      },
      {
        id: "detail:item",
        text: `Item: ${request.itemName}`,
        detail: request.itemId,
        selected: false,
      },
      {
        id: "detail:version",
        text: `Exact version: ${request.version}`,
        selected: false,
      },
      {
        id: "detail:reason",
        text: `Reason: ${request.reason}`,
        selected: false,
      },
      {
        id: "detail:asked-at",
        text: `Asked at: ${request.askedAt}`,
        selected: false,
      },
    ],
    actions: [
      {
        id: BACK_ACTION,
        label: "Back to requests",
        enabled: true,
        confirm: false,
      },
    ],
  };
}

export function createPendingReviewTerminalInbox(
  initialSnapshot: readonly WaitingRequest[],
  emit: (intent: PendingReviewTerminalInboxIntent) => void,
): PendingReviewTerminalInbox {
  let requests = cloneSnapshot(initialSnapshot);
  let selectedRequestId: string | null = null;
  let listFocusRequestId: string | null = null;
  let listNotice: string | undefined;
  let depth: "list" | "detail" = "list";

  function currentView(): ScreenView {
    if (depth === "detail" && selectedRequestId !== null) {
      const request = requests.find(
        (candidate) => candidate.id === selectedRequestId,
      );
      if (request !== undefined) return detailView(request);
    }
    return listView(requests, listNotice);
  }

  function returnToList(notify = true): void {
    depth = "list";
    selectedRequestId = null;
    const rows = listView(requests, listNotice).rows;
    const preferredRow =
      listFocusRequestId === null
        ? undefined
        : `${REQUEST_ROW_PREFIX}${listFocusRequestId}`;
    screen.update({
      ...listView(requests, listNotice),
      focusRowId:
        preferredRow !== undefined &&
        rows.some((row) => row.id === preferredRow)
          ? preferredRow
          : rows[0]?.id,
    });
    if (notify) emit({ type: "back" });
  }

  const screen = createScreen(listView(requests), (event: ScreenEvent) => {
    if (event.type === "close") {
      if (depth === "detail") {
        returnToList();
      } else {
        emit({ type: "close" });
      }
      return;
    }
    if (event.type !== "action") return;

    if (depth === "detail" && event.actionId === BACK_ACTION) {
      returnToList();
      return;
    }
    if (depth !== "list" || event.actionId !== OPEN_ACTION) return;
    const rowId = event.rowId;
    if (rowId === null || !rowId.startsWith(REQUEST_ROW_PREFIX)) return;
    const id = rowId.slice(REQUEST_ROW_PREFIX.length);
    const request = requests.find((candidate) => candidate.id === id);
    if (request === undefined) {
      listNotice =
        "That request is no longer waiting. The list has been refreshed.";
      screen.update(listView(requests, listNotice));
      return;
    }
    selectedRequestId = request.id;
    listFocusRequestId = request.id;
    depth = "detail";
    listNotice = undefined;
    screen.update(detailView(request));
    emit({ type: "open", requestId: request.id });
  });

  return {
    render(width: number): string[] {
      return screen.render(width);
    },
    handleInput(data: string): void {
      screen.handleInput(data);
    },
    refresh(nextSnapshot: readonly WaitingRequest[]): void {
      requests = cloneSnapshot(nextSnapshot);
      if (
        depth === "detail" &&
        !requests.some((request) => request.id === selectedRequestId)
      ) {
        depth = "list";
        selectedRequestId = null;
        listNotice =
          "The selected request is no longer waiting. The list has been refreshed.";
        const view = listView(requests, listNotice);
        screen.update({ ...view, focusRowId: view.rows[0]?.id });
        return;
      }
      screen.update(currentView());
    },
    snapshot(): readonly WaitingRequest[] {
      return Object.freeze(
        requests.map((request) => Object.freeze({ ...request })),
      );
    },
  };
}

import type {
  SourceEntry,
  SourceNotice,
  SourceState,
} from "../../../connectors/src/source-list.ts";
import type { SourceReviewChangeKind } from "../../../picker/src/source-review-actions.ts";
import { createScreen, type ScreenEvent, type ScreenView } from "./screen.ts";

export const PI_SOURCE_INSPECT_ACTION = "inspect-source";
export const PI_SOURCE_SELECT_ACTION = "select-source-review";
export const PI_SOURCE_LEAVE_PENDING_ACTION = "leave-source-pending";
export const PI_SOURCE_CANCEL_ACTION = "cancel-source-review";
export const PI_SOURCE_BACK_ACTION = "back-to-sources";

export type PiSourceReviewIntent =
  | {
      type: "select";
      sourceId: string;
      revision: number;
      changeKind: SourceReviewChangeKind;
      entry: SourceEntry;
    }
  | { type: "leave-pending"; sourceId: string; revision: number }
  | { type: "cancel" }
  | { type: "close" };

export type PiSourceChangeReview = {
  render(width: number): string[];
  handleInput(data: string): void;
  update(state: SourceState, notices?: readonly SourceNotice[]): void;
  snapshot(): SourceState;
};

type ReviewRow = { entry: SourceEntry; kind: SourceReviewChangeKind };

function cloneEntry(entry: SourceEntry): SourceEntry {
  return { ...entry };
}

function cloneState(state: SourceState): SourceState {
  return {
    list: { ...state.list, sources: state.list.sources.map(cloneEntry) },
    waiting: state.waiting.map(cloneEntry),
    ...(state.lobehubAvailability === undefined
      ? {}
      : { lobehubAvailability: { ...state.lobehubAvailability } }),
  };
}

function usable(state: SourceState): boolean {
  if (
    !state ||
    !state.list ||
    state.list.format !== 1 ||
    !Number.isSafeInteger(state.list.revision) ||
    state.list.revision < 0 ||
    !Array.isArray(state.list.sources) ||
    !Array.isArray(state.waiting)
  )
    return false;
  for (const entries of [state.list.sources, state.waiting]) {
    const ids = new Set<string>();
    for (const entry of entries) {
      if (
        !entry ||
        typeof entry.id !== "string" ||
        entry.id.length === 0 ||
        ids.has(entry.id)
      )
        return false;
      ids.add(entry.id);
    }
  }
  return true;
}

function entryKind(
  state: SourceState,
  entry: SourceEntry,
): SourceReviewChangeKind {
  return state.list.sources.some((active) => active.id === entry.id)
    ? "address-changed"
    : "new-source";
}

function noticeText(notices: readonly SourceNotice[]): string[] {
  return notices.map((notice) => notice.message);
}

function listView(
  state: SourceState,
  notices: readonly string[],
  selectedId: string | null,
): ScreenView {
  const active = new Set(state.list.sources.map((entry) => entry.id));
  const rows: ReviewRow[] = state.waiting.map((entry) => ({
    entry,
    kind: active.has(entry.id) ? "address-changed" : "new-source",
  }));
  return {
    title: "Source change review",
    query: "",
    notices: [
      `Displayed source list revision ${state.list.revision}. Selection is review intent only.`,
      ...notices,
    ],
    rows: rows.map(({ entry, kind }) => ({
      id: entry.id,
      text: `${kind === "new-source" ? "New source" : "Changed address"}: ${entry.name} (${entry.id})`,
      detail: `proposed ${entry.baseUrl}`,
      selected: entry.id === selectedId,
    })),
    actions: [
      {
        id: PI_SOURCE_INSPECT_ACTION,
        label: "Inspect proposed destination",
        enabled: rows.length > 0,
        confirm: false,
      },
      {
        id: PI_SOURCE_SELECT_ACTION,
        label: "Select for review",
        enabled: rows.length > 0,
        confirm: false,
      },
      {
        id: PI_SOURCE_LEAVE_PENDING_ACTION,
        label: "Leave pending",
        enabled: rows.length > 0,
        confirm: false,
      },
      {
        id: PI_SOURCE_CANCEL_ACTION,
        label: "Cancel review",
        enabled: true,
        confirm: false,
      },
    ],
  };
}

function detailsView(row: ReviewRow, stale: boolean): ScreenView {
  const { entry, kind } = row;
  return {
    title: "Proposed source destination",
    query: "",
    notices: [
      `${kind === "new-source" ? "New source" : "Changed address"}: ${entry.name} (${entry.id})`,
      ...(stale
        ? [
            "STALE: the proposed source changed while these details were open. Return to the list and inspect the current revision.",
          ]
        : []),
    ],
    rows: [
      {
        id: "destination",
        text: "Proposed address",
        detail: entry.baseUrl,
        selected: false,
      },
      {
        id: "connector",
        text: "Connector",
        detail: entry.connector,
        selected: false,
      },
      {
        id: "status",
        text: "Proposed enabled status",
        detail: entry.enabled ? "Enabled if separately opted in" : "Disabled",
        selected: false,
      },
      {
        id: "results",
        text: "Save results",
        detail: entry.saveResults ? "Yes" : "No",
        selected: false,
      },
    ],
    actions: [
      {
        id: PI_SOURCE_BACK_ACTION,
        label: "Back to sources",
        enabled: true,
        confirm: false,
      },
    ],
  };
}

export function createPiSourceChangeReview(
  initialState: SourceState,
  emit: (intent: PiSourceReviewIntent) => void,
  initialNotices: readonly SourceNotice[] = [],
): PiSourceChangeReview {
  if (!usable(initialState))
    throw new TypeError("Initial source review state is invalid");
  let current = cloneState(initialState);
  let notices = noticeText(initialNotices);
  let selectedId: string | null = null;
  let openRow: ReviewRow | null = null;
  let inspectedRowId: string | null = null;
  let stale = false;
  let screen = createScreen(listView(current, notices, selectedId), onEvent);

  function refreshView(): void {
    screen.update(
      openRow === null
        ? listView(current, notices, selectedId)
        : detailsView(openRow, stale),
    );
  }

  function restoreInspectedSourceFocus(): void {
    if (inspectedRowId === null) return;
    const focused = current.waiting.find(
      (entry) => entry.id === inspectedRowId,
    );
    if (focused !== undefined) {
      const focusedFirst = {
        ...current,
        waiting: [
          focused,
          ...current.waiting.filter((entry) => entry.id !== inspectedRowId),
        ],
      };
      screen = createScreen(
        listView(focusedFirst, notices, selectedId),
        onEvent,
      );
      screen.update(listView(current, notices, selectedId));
    }
    inspectedRowId = null;
  }

  function onEvent(event: ScreenEvent): void {
    if (event.type === "close") {
      emit({ type: "close" });
      return;
    }
    if (event.type !== "action") return;
    if (openRow !== null) {
      if (event.actionId === PI_SOURCE_BACK_ACTION) {
        openRow = null;
        stale = false;
        refreshView();
        restoreInspectedSourceFocus();
      }
      return;
    }
    if (event.actionId === PI_SOURCE_CANCEL_ACTION) {
      emit({ type: "cancel" });
      return;
    }
    const row = current.waiting.find((entry) => entry.id === event.rowId);
    if (row === undefined) return;
    const reviewRow = { entry: cloneEntry(row), kind: entryKind(current, row) };
    if (event.actionId === PI_SOURCE_INSPECT_ACTION) {
      inspectedRowId = row.id;
      openRow = reviewRow;
      stale = false;
      refreshView();
    } else if (event.actionId === PI_SOURCE_SELECT_ACTION) {
      selectedId = row.id;
      emit({
        type: "select",
        sourceId: row.id,
        revision: current.list.revision,
        changeKind: reviewRow.kind,
        entry: cloneEntry(row),
      });
      refreshView();
    } else if (event.actionId === PI_SOURCE_LEAVE_PENDING_ACTION) {
      emit({
        type: "leave-pending",
        sourceId: row.id,
        revision: current.list.revision,
      });
    }
  }

  return {
    render: (width) => screen.render(width),
    handleInput(data) {
      if (data === "\x1b" && openRow !== null) {
        openRow = null;
        stale = false;
        refreshView();
        restoreInspectedSourceFocus();
        return;
      }
      screen.handleInput(data);
    },
    update(nextState, nextNotices = []) {
      if (
        !usable(nextState) ||
        nextState.list.revision < current.list.revision
      ) {
        notices = [
          ...noticeText(nextNotices),
          "The incoming source list revision was unusable. Showing the last usable list.",
        ];
        refreshView();
        return;
      }
      const next = cloneState(nextState);
      if (openRow !== null) {
        const changed = next.waiting.find(
          (entry) => entry.id === openRow?.entry.id,
        );
        if (
          changed === undefined ||
          JSON.stringify(changed) !== JSON.stringify(openRow.entry)
        )
          stale = true;
      }
      current = next;
      notices = noticeText(nextNotices);
      refreshView();
    },
    snapshot: () => cloneState(current),
  };
}

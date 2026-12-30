import type {
  BeltOrigin,
  LibraryEntry,
} from "../../../core/src/belt-library.ts";
import {
  createScreen,
  type ScreenAction,
  type ScreenEvent,
  type ScreenRow,
  type ScreenView,
} from "./screen.ts";

type ReadOnlyLibrary = {
  list(): Promise<{ entries: LibraryEntry[]; unreadable: string[] }>;
  get(id: string): Promise<LibraryEntry | undefined>;
};

export type PiLibraryOriginBrowserIntent =
  { type: "inspect"; id: string } | { type: "close" };

export type PiLibraryOriginBrowser = {
  render(width: number): string[];
  handleInput(data: string): Promise<void>;
  refresh(): Promise<void>;
  selectedId(): string | null;
};

export const INSPECT_LIBRARY_ENTRY_ACTION = "inspect-library-entry";
export const REFRESH_LIBRARY_ACTION = "refresh-library";
export type LibraryOriginFilter = "all" | BeltOrigin;

type BrowserState = {
  entries: LibraryEntry[];
  unreadableCount: number;
  query: string;
  selectedId: string | null;
  selectedVersion: string | null;
  notice: string;
};

function queryParts(state: BrowserState): {
  filter: LibraryOriginFilter;
  query: string;
} {
  const match = /^origin:(all|saved|imported)(?:\s+|$)/i.exec(
    state.query.trim(),
  );
  const filter = match?.[1]?.toLowerCase() as LibraryOriginFilter | undefined;
  return {
    filter: filter ?? "all",
    query: (match ? state.query.trim().slice(match[0].length) : state.query)
      .trim()
      .toLocaleLowerCase(),
  };
}

function visibleEntries(state: BrowserState): LibraryEntry[] {
  const { filter, query } = queryParts(state);
  return state.entries.filter(
    (entry) =>
      (filter === "all" || entry.origin === filter) &&
      (query === "" ||
        entry.name.toLocaleLowerCase().includes(query) ||
        entry.version.toLocaleLowerCase().includes(query)),
  );
}

function toView(state: BrowserState): ScreenView {
  const entries = visibleEntries(state);
  const notices = [`Origin: ${queryParts(state).filter}`];
  if (state.unreadableCount > 0) {
    notices.push(`${state.unreadableCount} unreadable record(s) omitted.`);
  }
  if (state.notice) notices.push(state.notice);
  const rows: ScreenRow[] = entries.map((entry) => ({
    id: entry.id,
    text: `${entry.name} ${entry.version} [${entry.origin}]`,
    detail: `Entry ID: ${entry.id}`,
    selected: state.selectedId === entry.id,
  }));
  const actions: ScreenAction[] = [
    {
      id: INSPECT_LIBRARY_ENTRY_ACTION,
      label: "Inspect selected entry",
      enabled:
        state.selectedId !== null &&
        entries.some((entry) => entry.id === state.selectedId),
      confirm: false,
    },
    {
      id: REFRESH_LIBRARY_ACTION,
      label: "Refresh",
      enabled: true,
      confirm: false,
    },
  ];
  return {
    title: "Personal belt library",
    query: state.query,
    notices,
    rows,
    actions,
  };
}

export function createPiLibraryOriginBrowser(
  library: ReadOnlyLibrary,
  emit: (intent: PiLibraryOriginBrowserIntent) => void,
  initial?: { entries: LibraryEntry[]; unreadable: string[] },
): PiLibraryOriginBrowser {
  const state: BrowserState = {
    entries: initial?.entries.map((entry) => ({ ...entry })) ?? [],
    unreadableCount: initial?.unreadable.length ?? 0,
    query: "",
    selectedId: null,
    selectedVersion: null,
    notice: "",
  };
  let refreshing = false;
  let inspectionRequest = 0;
  let open = true;
  let pending: Promise<void> = Promise.resolve();

  const invalidateInspection = () => {
    inspectionRequest += 1;
  };

  const update = () => screen.update(toView(state));
  const refresh = async () => {
    if (refreshing) return;
    refreshing = true;
    try {
      const snapshot = await library.list();
      const previous = state.selectedId
        ? state.entries.find((entry) => entry.id === state.selectedId)
        : undefined;
      const current = previous
        ? snapshot.entries.find((entry) => entry.id === previous.id)
        : undefined;
      state.entries = snapshot.entries.map((entry) => ({ ...entry }));
      state.unreadableCount = snapshot.unreadable.length;
      if (previous && (!current || current.version !== state.selectedVersion)) {
        invalidateInspection();
        state.selectedId = null;
        state.selectedVersion = null;
        state.notice = current
          ? "The selected entry changed. Select it again."
          : "The selected entry is no longer available. Select another entry.";
      } else {
        state.notice = "Library refreshed.";
      }
      update();
    } catch {
      state.notice = "The library could not be read. Refresh again.";
      update();
    } finally {
      refreshing = false;
    }
  };

  const screen = createScreen(toView(state), (event: ScreenEvent) => {
    if (event.type === "close") {
      open = false;
      invalidateInspection();
      emit({ type: "close" });
      return;
    }
    if (event.type === "query") {
      state.query = event.text;
      if (
        state.selectedId !== null &&
        !visibleEntries(state).some((entry) => entry.id === state.selectedId)
      ) {
        invalidateInspection();
        state.selectedId = null;
        state.selectedVersion = null;
      }
      update();
      return;
    }
    if (event.type === "toggle") {
      const entry = visibleEntries(state).find(
        (item) => item.id === event.rowId,
      );
      if (!entry) return;
      if (state.selectedId === entry.id) {
        invalidateInspection();
        state.selectedId = null;
        state.selectedVersion = null;
      } else {
        invalidateInspection();
        state.selectedId = entry.id;
        state.selectedVersion = entry.version;
      }
      state.notice = "";
      update();
      return;
    }
    if (event.type !== "action") return;
    if (event.actionId === REFRESH_LIBRARY_ACTION) {
      pending = refresh();
      return;
    }
    if (event.actionId !== INSPECT_LIBRARY_ENTRY_ACTION || !state.selectedId)
      return;
    const id = state.selectedId;
    const version = state.selectedVersion;
    const request = ++inspectionRequest;
    pending = library
      .get(id)
      .then((entry) => {
        if (
          !open ||
          request !== inspectionRequest ||
          state.selectedId !== id ||
          state.selectedVersion !== version
        ) {
          return;
        }
        if (!entry || entry.version !== version) {
          invalidateInspection();
          state.selectedId = null;
          state.selectedVersion = null;
          state.notice = entry
            ? "The selected entry changed. Select it again."
            : "The selected entry is no longer available. Select another entry.";
          update();
          return;
        }
        emit({ type: "inspect", id });
      })
      .catch(() => {
        state.notice =
          "The selected entry could not be checked. Refresh and select it again.";
        update();
      });
  });

  return {
    render: (width) => screen.render(width),
    handleInput: async (data) => {
      screen.handleInput(data);
      await pending;
    },
    refresh,
    selectedId: () => state.selectedId,
  };
}

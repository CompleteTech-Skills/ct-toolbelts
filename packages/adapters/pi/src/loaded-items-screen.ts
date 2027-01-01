import {
  REFRESH_LOADED_ITEMS_ACTION,
  sortBySize,
  type LoadedRow,
  type LoadedSnapshot,
} from "../../../picker/src/loaded-items.ts";
import type { ScoreWarning } from "../../../picker/src/score-warning.ts";
import {
  createScreen,
  type ScreenAction,
  type ScreenEvent,
  type ScreenRow,
  type ScreenView,
} from "./screen.ts";

export { REFRESH_LOADED_ITEMS_ACTION };
export const UNLOAD_ITEM_ACTION = "unload";

const LOADED_ROW_PREFIX = "loaded:";
const RETAINED_ROW_PREFIX = "retained:";

export type LoadedItemsScreenIntent =
  { type: "unload"; id: string } | { type: "refresh" } | { type: "close" };

export type LoadedItemsScreenViewOptions = {
  notice?: string;
  recoveryOnly?: boolean;
};

export type LoadedItemsScreen = {
  render(width: number): string[];
  handleInput(data: string): void;
  refresh(
    snapshot: LoadedSnapshot,
    notice?: string,
    recoveryOnly?: boolean,
  ): void;
  snapshot(): LoadedSnapshot;
};

function cloneWarning(warning: ScoreWarning): ScoreWarning {
  return {
    score: warning.score,
    level: warning.level,
    label: warning.label,
    symbol: warning.symbol,
    message: warning.message,
    note: warning.note,
    confirm: warning.confirm,
  };
}

function cloneSnapshot(snapshot: LoadedSnapshot): LoadedSnapshot {
  return {
    loaded: sortBySize(snapshot.loaded),
    staying: sortBySize(snapshot.staying),
    warning: cloneWarning(snapshot.warning),
  };
}

function assertUniqueIds(rows: readonly LoadedRow[], group: string): void {
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.id)) {
      throw new RangeError(`Duplicate ${group} item id: ${row.id}`);
    }
    seen.add(row.id);
  }
}

function loadedRowId(id: string): string {
  return `${LOADED_ROW_PREFIX}${id}`;
}

function retainedRowId(id: string): string {
  return `${RETAINED_ROW_PREFIX}${id}`;
}

function formatWarningNotices(warning: ScoreWarning): string[] {
  const notices = [`${warning.symbol} ${warning.label} ${warning.score}`];
  if (warning.message !== null) {
    notices.push(warning.message);
  }
  if (warning.note !== null) {
    notices.push(warning.note);
  }
  return notices;
}

function toLoadedScreenRow(row: LoadedRow): ScreenRow {
  return {
    id: loadedRowId(row.id),
    text: `${row.kind}: ${row.name}`,
    detail: `about ${row.tokens} tokens (estimate) | ${row.id}`,
    selected: false,
  };
}

function toRetainedScreenRow(row: LoadedRow): ScreenRow {
  return {
    id: retainedRowId(row.id),
    text: `${row.kind}: ${row.name}`,
    detail: `unloaded, still in context | about ${row.tokens} tokens (estimate) | ${row.id}`,
    selected: false,
  };
}

export function loadedItemsScreenView(
  snapshot: LoadedSnapshot,
  options: LoadedItemsScreenViewOptions = {},
): ScreenView {
  const loaded = sortBySize(snapshot.loaded);
  const staying = sortBySize(snapshot.staying);
  assertUniqueIds(loaded, "loaded");
  assertUniqueIds(staying, "retained");

  const notices = formatWarningNotices(snapshot.warning);
  if (options.notice !== undefined && options.notice !== "") {
    notices.push(options.notice);
  }
  if (staying.length > 0) {
    notices.push(
      "Unloaded, still in context. A new session clears retained items.",
    );
  }

  const rows: ScreenRow[] = [
    ...loaded.map(toLoadedScreenRow),
    ...staying.map(toRetainedScreenRow),
  ];

  const actions: ScreenAction[] = [
    {
      id: UNLOAD_ITEM_ACTION,
      label: "Unload",
      enabled: loaded.length > 0 && options.recoveryOnly !== true,
      confirm: true,
    },
    {
      id: REFRESH_LOADED_ITEMS_ACTION,
      label: "Refresh",
      enabled: true,
      confirm: false,
    },
  ];

  return {
    title: "Loaded items",
    query: "",
    notices,
    rows,
    actions,
  };
}

export function resolveLoadedItemsEvent(
  event: ScreenEvent,
  snapshot: LoadedSnapshot,
): LoadedItemsScreenIntent | null {
  if (event.type === "close") {
    return { type: "close" };
  }
  if (event.type !== "action") {
    return null;
  }
  if (event.actionId === REFRESH_LOADED_ITEMS_ACTION) {
    return { type: "refresh" };
  }
  if (event.actionId !== UNLOAD_ITEM_ACTION || event.rowId === null) {
    return null;
  }
  if (!event.rowId.startsWith(LOADED_ROW_PREFIX)) {
    return null;
  }
  const exactId = event.rowId.slice(LOADED_ROW_PREFIX.length);
  const match = snapshot.loaded.find((row) => row.id === exactId);
  if (match === undefined) {
    return null;
  }
  return { type: "unload", id: match.id };
}

export function createLoadedItemsScreen(
  initialSnapshot: LoadedSnapshot,
  emit: (intent: LoadedItemsScreenIntent) => void,
  options: LoadedItemsScreenViewOptions = {},
): LoadedItemsScreen {
  let current = cloneSnapshot(initialSnapshot);
  const screen = createScreen(
    loadedItemsScreenView(current, options),
    (event) => {
      const intent = resolveLoadedItemsEvent(event, current);
      if (intent !== null) {
        emit(intent);
      }
    },
  );

  return {
    render(width: number): string[] {
      return screen.render(width);
    },
    handleInput(data: string): void {
      screen.handleInput(data);
    },
    refresh(
      nextSnapshot: LoadedSnapshot,
      notice?: string,
      recoveryOnly = false,
    ): void {
      const next = cloneSnapshot(nextSnapshot);
      const view = loadedItemsScreenView(next, { notice, recoveryOnly });
      current = next;
      screen.update(view);
    },
    snapshot(): LoadedSnapshot {
      return cloneSnapshot(current);
    },
  };
}

import {
  handleUnload,
  type LoadedRow,
  type LoadedSnapshot,
  type UnloadDeps,
} from "./loaded-items.ts";
import {
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

type SessionUnloadHistory = {
  removed: Map<string, LoadedRow>;
  awaitingRefresh: Map<string, LoadedRow>;
  knownRows: Map<string, LoadedRow>;
  current: LoadedSnapshot | undefined;
  lastReadFailed: boolean;
};

function rowDescription(row: LoadedRow): string {
  return `${row.kind}: ${row.name} (item ${row.id}, about ${row.tokens} tokens)`;
}

function historySection(history: SessionUnloadHistory): ViewNode | undefined {
  if (history.removed.size === 0 && history.awaitingRefresh.size === 0) {
    return undefined;
  }

  const children: ViewNode[] = [el("h2", {}, "This session")];
  if (history.removed.size > 0) {
    children.push(
      el("h3", {}, "Successfully unloaded"),
      el(
        "ul",
        {},
        ...[...history.removed.values()].map((row) =>
          el("li", {}, rowDescription(row)),
        ),
      ),
    );
  }
  if (history.awaitingRefresh.size > 0) {
    children.push(
      el(
        "p",
        {},
        "Unload succeeded; refresh is needed to confirm the current list and score.",
      ),
      el(
        "ul",
        {},
        ...[...history.awaitingRefresh.values()].map((row) =>
          el("li", {}, rowDescription(row)),
        ),
      ),
    );
  }
  if (history.current !== undefined) {
    const awaitingIds = new Set(history.awaitingRefresh.keys());
    const staying = history.current.staying.filter(
      (row) => !awaitingIds.has(row.id),
    );
    const loaded = history.current.loaded.filter(
      (row) => !awaitingIds.has(row.id),
    );
    children.push(
      el(
        "p",
        {},
        `${history.lastReadFailed ? "Last known score" : "Displayed score"}${awaitingIds.size > 0 ? " (before pending unload)" : ""}: ${history.current.warning.score}`,
      ),
    );
    if (staying.length > 0) {
      children.push(
        el(
          "h3",
          {},
          history.lastReadFailed
            ? "Last known text still counts in context"
            : "Text still counts in context",
        ),
        el(
          "ul",
          {},
          ...staying.map((row) => el("li", {}, rowDescription(row))),
        ),
      );
    } else if (loaded.length === 0 && history.awaitingRefresh.size === 0) {
      children.push(
        el(
          "p",
          {},
          history.lastReadFailed
            ? "Last known snapshot had no loaded items."
            : "No loaded items remain.",
        ),
      );
    }
    if (loaded.length > 0) {
      children.push(
        el(
          "h3",
          {},
          history.lastReadFailed
            ? "Last known loaded items"
            : "Currently loaded",
        ),
        el("ul", {}, ...loaded.map((row) => el("li", {}, rowDescription(row)))),
      );
    }
  } else {
    children.push(el("p", {}, "Displayed score: unavailable until refresh."));
  }
  return el("section", {}, ...children);
}

/** Keep a session-local unload summary over the existing unload handler. */
export function createLoadedItemsUnloadHistory(deps: UnloadDeps): {
  handle(values: ActionValues): Promise<PickerView>;
} {
  const history: SessionUnloadHistory = {
    removed: new Map(),
    awaitingRefresh: new Map(),
    knownRows: new Map(),
    current: undefined,
    lastReadFailed: false,
  };
  let recoveringInitialRead = false;
  const trackedDeps: UnloadDeps = {
    ...deps,
    async read() {
      let current: LoadedSnapshot;
      try {
        current = await deps.read();
      } catch (error) {
        history.lastReadFailed = true;
        throw error;
      }
      recoveringInitialRead = false;
      history.lastReadFailed = false;
      history.current = current;
      for (const row of current.loaded) history.knownRows.set(row.id, row);
      for (const [id, row] of history.awaitingRefresh) {
        if (!current.loaded.some((loaded) => loaded.id === id)) {
          history.awaitingRefresh.delete(id);
          history.removed.set(id, row);
        }
      }
      return current;
    },
    async unload(id) {
      const row = history.knownRows.get(id);
      const result = await deps.unload(id);
      if (result.ok && row !== undefined) {
        history.awaitingRefresh.set(id, row);
      }
      return result;
    },
  };

  return {
    async handle(values) {
      const view = await handleUnload(values, trackedDeps);
      if (view.initialReadFailed) {
        // A concurrent read may already have supplied a fresh snapshot.
        recoveringInitialRead = history.lastReadFailed;
        return view;
      }
      if (recoveringInitialRead) return view;
      const section = historySection(history);
      if (section === undefined) return view;
      return {
        ...view,
        body: [...view.body, section],
      };
    },
  };
}

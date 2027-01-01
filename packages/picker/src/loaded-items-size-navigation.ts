import {
  handleUnload,
  initialReadFailureView,
  REFRESH_LOADED_ITEMS_ACTION,
  sortBySize,
  unloadControlId,
  type LoadedSnapshot,
  type UnloadDeps,
} from "./loaded-items.ts";
import {
  retainedAnnouncement,
  retainedSection,
  type NewSessionSupport,
} from "./retained-items.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import { scoreWarningText } from "./score-warning.ts";

export const LOADED_ITEMS_SIZE_PAGE_ACTION = "loaded-items-size-page";

export type LoadedItemsSizePage = {
  readonly view: PickerView;
  readonly anchorId: string | null;
  readonly first: number;
  readonly last: number;
  readonly total: number;
};

export type LoadedItemsSizeNavigationDeps = UnloadDeps & {
  readonly pageSize?: number;
};

function pageSize(value: number | undefined): number {
  const size = value ?? 10;
  if (!Number.isInteger(size) || size < 1 || size > 100) {
    throw new RangeError("pageSize must be an integer from 1 to 100");
  }
  return size;
}

function readValue(values: ActionValues, key: string): string | null {
  const raw = values[key];
  return Array.isArray(raw) && raw.length === 1 ? (raw[0] ?? null) : null;
}

function warning(snapshot: LoadedSnapshot): ViewNode {
  const value = snapshot.warning;
  const children: ViewNode[] = [
    el(
      "p",
      {},
      el("strong", {}, `${value.symbol} ${value.label}`),
      ` ${value.score}`,
    ),
  ];
  if (value.message !== null) children.push(el("p", {}, value.message));
  if (value.note !== null) children.push(el("p", {}, value.note));
  return el("section", {}, ...children);
}

function makePage(
  snapshot: LoadedSnapshot,
  anchorId: string | null,
  size: number,
  notice?: string,
  newSession?: NewSessionSupport,
): LoadedItemsSizePage {
  const rows = sortBySize(snapshot.loaded);
  const found =
    anchorId === null ? 0 : rows.findIndex((row) => row.id === anchorId);
  const start = found < 0 ? 0 : Math.floor(found / size) * size;
  const visible = rows.slice(start, start + size);
  const nextAnchor =
    found >= 0 && found < rows.length
      ? rows[found]!.id
      : (visible[0]?.id ?? null);
  const first = rows.length === 0 ? 0 : start + 1;
  const last = start + visible.length;
  const body: ViewNode[] = [warning(snapshot)];
  if (notice !== undefined) body.push(el("p", { role: "status" }, notice));
  body.push(
    el(
      "p",
      { role: "status" },
      `Showing ${first}–${last} of ${rows.length} loaded items.`,
    ),
  );
  const itemNodes = visible.map((row) =>
    el(
      "li",
      {},
      `${row.kind}: ${row.name} — about ${row.tokens} tokens (estimate) `,
      actionForm(
        "unload",
        { item: row.id, anchor: nextAnchor ?? "" },
        el(
          "button",
          { type: "submit", id: unloadControlId(row.id) },
          `Unload ${row.name}`,
        ),
      ),
    ),
  );
  body.push(
    el(
      "section",
      {},
      el("h2", {}, "Loaded items"),
      ...(rows.length === 0
        ? [el("p", {}, "No loaded items.")]
        : [el("ul", {}, ...itemNodes)]),
    ),
  );
  const previousAnchor = start > 0 ? rows[start - size]?.id : undefined;
  const nextPageAnchor = rows[start + size]?.id;
  const navigation: ViewNode[] = [];
  if (previousAnchor !== undefined) {
    navigation.push(
      actionForm(
        LOADED_ITEMS_SIZE_PAGE_ACTION,
        { anchor: previousAnchor },
        el("button", { type: "submit" }, "Previous page"),
      ),
    );
  }
  if (nextPageAnchor !== undefined) {
    navigation.push(
      actionForm(
        LOADED_ITEMS_SIZE_PAGE_ACTION,
        { anchor: nextPageAnchor },
        el("button", { type: "submit" }, "Next page"),
      ),
    );
  }
  if (navigation.length > 0)
    body.push(
      el("section", { "aria-label": "Loaded items pages" }, ...navigation),
    );
  let announcement: string | null =
    notice ?? scoreWarningText(snapshot.warning);
  if (snapshot.staying.length > 0 && newSession !== undefined) {
    const retained = retainedSection(snapshot.staying, newSession);
    if (retained !== null) body.push(retained);
    const retainedNote = retainedAnnouncement(snapshot.staying);
    if (retainedNote !== null && !announcement.includes(retainedNote)) {
      announcement = `${announcement} ${retainedNote}`;
    }
  } else if (snapshot.staying.length > 0) {
    body.push(
      el(
        "section",
        {},
        el("h2", {}, "Unloaded, but still counting"),
        el("p", {}, "A new session clears them."),
        el(
          "ul",
          {},
          ...sortBySize(snapshot.staying).map((row) =>
            el(
              "li",
              {},
              `${row.kind}: ${row.name} — about ${row.tokens} tokens (estimate)`,
            ),
          ),
        ),
      ),
    );
  }
  return {
    view: {
      title: "Loaded items",
      body,
      announcement,
    },
    anchorId: nextAnchor,
    first,
    last,
    total: rows.length,
  };
}

export function loadedItemsSizePage(
  snapshot: LoadedSnapshot,
  options: {
    readonly anchorId?: string;
    readonly pageSize?: number;
    readonly notice?: string;
    readonly newSession?: NewSessionSupport;
  } = {},
): LoadedItemsSizePage {
  return makePage(
    snapshot,
    options.anchorId ?? null,
    pageSize(options.pageSize),
    options.notice,
    options.newSession,
  );
}

function recoveryPage(view: PickerView): LoadedItemsSizePage {
  return { view, anchorId: null, first: 0, last: 0, total: 0 };
}

export async function handleLoadedItemsSizeNavigation(
  values: ActionValues,
  deps: LoadedItemsSizeNavigationDeps,
): Promise<LoadedItemsSizePage> {
  const size = pageSize(deps.pageSize);
  const action = readValue(values, "action");
  const requestedAnchor = readValue(values, "anchor");
  if (action === REFRESH_LOADED_ITEMS_ACTION) {
    try {
      const refreshed = await deps.read();
      return makePage(
        refreshed,
        requestedAnchor,
        size,
        `Loaded items and score refreshed. ${scoreWarningText(refreshed.warning)}`,
        deps.newSession,
      );
    } catch {
      const notice =
        "Refresh failed. The updated size and score data are unavailable. Refresh to read the current state.";
      return {
        view: {
          title: "Loaded items",
          body: [
            el("p", { role: "status" }, notice),
            actionForm(
              REFRESH_LOADED_ITEMS_ACTION,
              {},
              el(
                "button",
                { type: "submit" },
                "Refresh loaded items and score",
              ),
            ),
          ],
          announcement: notice,
        },
        anchorId: null,
        first: 0,
        last: 0,
        total: 0,
      };
    }
  }
  if (action === LOADED_ITEMS_SIZE_PAGE_ACTION) {
    const snapshot = await deps.read();
    return makePage(
      snapshot,
      requestedAnchor,
      size,
      undefined,
      deps.newSession,
    );
  }
  const itemId = readValue(values, "item");
  let before: LoadedSnapshot;
  try {
    before = await deps.read();
  } catch {
    return recoveryPage(initialReadFailureView());
  }
  const ordered = sortBySize(before.loaded);
  const index =
    itemId === null ? -1 : ordered.findIndex((row) => row.id === itemId);
  const outcome = await handleUnload(values, deps);
  if (outcome.initialReadFailed) return recoveryPage(outcome);
  let after: LoadedSnapshot;
  try {
    after = await deps.read();
  } catch {
    const unavailable =
      "The updated size and score data are unavailable. Refresh to read the current state.";
    if (outcome.announcement?.includes(unavailable)) {
      return recoveryPage(outcome);
    }
    const notice = `${outcome.announcement ?? "The unload outcome could not be confirmed."} The updated size and score data are unavailable. Refresh to read the current state.`;
    return {
      view: {
        title: "Loaded items",
        body: [
          el("p", { role: "status" }, notice),
          actionForm(
            REFRESH_LOADED_ITEMS_ACTION,
            {},
            el("button", { type: "submit" }, "Refresh loaded items and score"),
          ),
        ],
        announcement: notice,
      },
      anchorId: null,
      first: 0,
      last: 0,
      total: 0,
    };
  }
  let anchor = requestedAnchor;
  if (itemId !== null && index >= 0) {
    const remainingIds = new Set(after.loaded.map((row) => row.id));
    if (!remainingIds.has(itemId)) {
      anchor = null;
      for (let i = index + 1; i < ordered.length; i += 1) {
        const candidateId = ordered[i]!.id;
        if (remainingIds.has(candidateId)) {
          anchor = candidateId;
          break;
        }
      }
      if (anchor === null) {
        for (let i = index - 1; i >= 0; i -= 1) {
          const candidateId = ordered[i]!.id;
          if (remainingIds.has(candidateId)) {
            anchor = candidateId;
            break;
          }
        }
      }
    }
  }
  return makePage(
    after,
    anchor,
    size,
    outcome.announcement ?? scoreWarningText(after.warning),
    deps.newSession,
  );
}

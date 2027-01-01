import { createHash } from "node:crypto";
import {
  REFRESH_LOADED_ITEMS_ACTION,
  handleUnload,
  sortBySize,
  type LoadedRow,
  type LoadedSnapshot,
  type UnloadDeps,
} from "./loaded-items.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import {
  retainedAnnouncement,
  retainedSection,
  type NewSessionSupport,
} from "./retained-items.ts";
import { scoreWarningText, type ScoreWarning } from "./score-warning.ts";

export const FIND_LOADED_ITEM_ACTION = "find-loaded-item";
export const CLEAR_LOADED_ITEM_SEARCH_ACTION = "clear-loaded-item-search";
export const PREVIOUS_LOADED_ITEM_MATCH_ACTION = "previous-loaded-item-match";
export const NEXT_LOADED_ITEM_MATCH_ACTION = "next-loaded-item-match";

export type MatchSection = "loaded" | "retained";

export type LoadedItemMatch = {
  readonly id: string;
  readonly kind: LoadedRow["kind"];
  readonly name: string;
  readonly tokens: number;
  readonly section: MatchSection;
  readonly sectionPosition: number;
  readonly sectionTotal: number;
  readonly matchIndex: number;
  readonly matchPosition: number;
  readonly matchTotal: number;
};

export type LoadedItemNameNavigationState = {
  readonly query: string;
  readonly matches: readonly LoadedItemMatch[];
  readonly currentIndex: number | null;
  readonly currentMatch: LoadedItemMatch | null;
  readonly snapshot: LoadedSnapshot | null;
  readonly view: PickerView;
};

export type LoadedItemNameNavigation = {
  refresh(): Promise<LoadedItemNameNavigationState>;
  handle(values: ActionValues): Promise<LoadedItemNameNavigationState>;
  view(): PickerView;
  state(): LoadedItemNameNavigationState;
};

function readSingleString(
  values: ActionValues,
  key: string,
):
  | { ok: true; present: false }
  | { ok: true; present: true; value: string }
  | { ok: false } {
  if (!Object.hasOwn(values, key)) {
    return { ok: true, present: false };
  }
  const raw = values[key];
  if (!Array.isArray(raw) || raw.length !== 1 || typeof raw[0] !== "string") {
    return { ok: false };
  }
  return { ok: true, present: true, value: raw[0] };
}

function normalizeQuery(raw: string): string {
  return raw.trim().toLowerCase();
}

function unloadControlId(itemId: string): string {
  const digest = createHash("sha256").update(itemId, "utf8").digest("hex");
  return `unload-item-${digest}`;
}

function rowText(row: LoadedRow): string {
  return `${row.kind}: ${row.name} — about ${row.tokens} tokens (estimate)`;
}

function sectionLabel(section: MatchSection): string {
  return section === "loaded" ? "Loaded items" : "Unloaded, but still counting";
}

function matchSummaryText(match: LoadedItemMatch): string {
  return `Match ${match.matchPosition} of ${match.matchTotal}: ${match.kind} ${match.name}, about ${match.tokens} tokens (estimate), position ${match.sectionPosition} of ${match.sectionTotal} in ${sectionLabel(match.section)}.`;
}

/**
 * Finds all items matching `rawQuery` (case-insensitive substring on `name`)
 * across loaded rows and the separate retained section without changing order.
 */
export function findLoadedItemMatches(
  snapshot: LoadedSnapshot,
  rawQuery: string,
): LoadedItemMatch[] {
  const normalized = normalizeQuery(rawQuery);
  if (normalized === "") return [];

  const loaded = sortBySize(snapshot.loaded);
  const staying = sortBySize(snapshot.staying);

  const rawMatches: Array<{
    row: LoadedRow;
    section: MatchSection;
    sectionPosition: number;
    sectionTotal: number;
  }> = [];

  for (let i = 0; i < loaded.length; i += 1) {
    const row = loaded[i]!;
    if (row.name.toLowerCase().includes(normalized)) {
      rawMatches.push({
        row,
        section: "loaded",
        sectionPosition: i + 1,
        sectionTotal: loaded.length,
      });
    }
  }

  for (let i = 0; i < staying.length; i += 1) {
    const row = staying[i]!;
    if (row.name.toLowerCase().includes(normalized)) {
      rawMatches.push({
        row,
        section: "retained",
        sectionPosition: i + 1,
        sectionTotal: staying.length,
      });
    }
  }

  const total = rawMatches.length;
  return rawMatches.map((entry, idx) => ({
    id: entry.row.id,
    kind: entry.row.kind,
    name: entry.row.name,
    tokens: entry.row.tokens,
    section: entry.section,
    sectionPosition: entry.sectionPosition,
    sectionTotal: entry.sectionTotal,
    matchIndex: idx,
    matchPosition: idx + 1,
    matchTotal: total,
  }));
}

function warningSection(warning: ScoreWarning): ViewNode {
  const children: ViewNode[] = [
    el(
      "p",
      {},
      el("strong", {}, `${warning.symbol} ${warning.label}`),
      ` ${warning.score}`,
    ),
  ];
  if (warning.message !== null) {
    children.push(el("p", {}, warning.message));
  }
  if (warning.note !== null) {
    children.push(el("p", {}, warning.note));
  }
  return el("section", {}, ...children);
}

function searchSection(
  query: string,
  matches: readonly LoadedItemMatch[],
  currentIndex: number | null,
): ViewNode {
  const currentMatch =
    currentIndex !== null ? (matches[currentIndex] ?? null) : null;
  const children: ViewNode[] = [
    el("h2", {}, "Find item by name"),
    actionForm(
      FIND_LOADED_ITEM_ACTION,
      {},
      el(
        "label",
        { for: "loaded-item-search-query" },
        "Item name",
        el("input", {
          id: "loaded-item-search-query",
          type: "search",
          name: "query",
          value: query,
        }),
      ),
      el("button", { type: "submit", id: "find-loaded-item-submit" }, "Find"),
    ),
  ];

  if (query.trim() !== "") {
    children.push(
      actionForm(
        CLEAR_LOADED_ITEM_SEARCH_ACTION,
        {},
        el(
          "button",
          { type: "submit", id: "clear-loaded-item-search" },
          "Clear search",
        ),
      ),
    );
  }

  if (currentMatch !== null) {
    children.push(
      el(
        "p",
        { id: "loaded-item-match-summary" },
        matchSummaryText(currentMatch),
      ),
    );

    const navControls: ViewNode[] = [];
    if (currentMatch.matchIndex > 0) {
      navControls.push(
        actionForm(
          PREVIOUS_LOADED_ITEM_MATCH_ACTION,
          { query },
          el(
            "button",
            { type: "submit", id: "loaded-item-match-prev" },
            "Previous match",
          ),
        ),
      );
    }
    if (currentMatch.matchIndex + 1 < currentMatch.matchTotal) {
      navControls.push(
        actionForm(
          NEXT_LOADED_ITEM_MATCH_ACTION,
          { query },
          el(
            "button",
            { type: "submit", id: "loaded-item-match-next" },
            "Next match",
          ),
        ),
      );
    }
    if (navControls.length > 0) {
      children.push(
        el("div", { "aria-label": "Match navigation" }, ...navControls),
      );
    }

    if (currentMatch.section === "loaded") {
      children.push(
        actionForm(
          "unload",
          { item: currentMatch.id },
          el(
            "button",
            { type: "submit", id: "loaded-item-match-unload" },
            `Unload current match ${currentMatch.name}`,
          ),
        ),
      );
    } else {
      children.push(
        el(
          "p",
          {},
          "This match is already unloaded and still in context. A new session clears it.",
        ),
      );
    }
  } else if (query.trim() !== "") {
    children.push(el("p", {}, `No items match "${query.trim()}".`));
  }

  return el("section", { "aria-label": "Find item by name" }, ...children);
}

function renderLoadedList(
  loaded: readonly LoadedRow[],
  matchById: ReadonlyMap<string, LoadedItemMatch>,
  currentMatch: LoadedItemMatch | null,
): ViewNode {
  const loadedChildren: ViewNode[] = [el("h2", {}, "Loaded items")];
  if (loaded.length === 0) {
    loadedChildren.push(el("p", {}, "No loaded items."));
  } else {
    loadedChildren.push(
      el(
        "ul",
        {},
        ...loaded.map((row) => {
          const match = matchById.get(row.id);
          const isCurrent =
            currentMatch !== null &&
            currentMatch.section === "loaded" &&
            currentMatch.id === row.id;
          const attrs: Record<string, string | true> = {};
          if (match !== undefined) {
            attrs["data-match-position"] = String(match.matchPosition);
          }
          if (isCurrent) {
            attrs["aria-current"] = "true";
            attrs["data-current-match"] = "true";
          }
          return el(
            "li",
            attrs,
            el("span", {}, rowText(row)),
            ...(match !== undefined
              ? [
                  " ",
                  el(
                    "small",
                    {},
                    `(match ${match.matchPosition} of ${match.matchTotal}, position ${match.sectionPosition} of ${match.sectionTotal})`,
                  ),
                ]
              : []),
            " ",
            actionForm(
              "unload",
              { item: row.id },
              el(
                "button",
                { type: "submit", id: unloadControlId(row.id) },
                `Unload ${row.name}`,
              ),
            ),
          );
        }),
      ),
    );
  }
  return el("section", {}, ...loadedChildren);
}

function renderRetainedList(
  staying: readonly LoadedRow[],
  matchById: ReadonlyMap<string, LoadedItemMatch>,
  currentMatch: LoadedItemMatch | null,
  newSession?: NewSessionSupport,
): ViewNode | null {
  if (staying.length === 0) return null;

  if (newSession !== undefined) {
    const base = retainedSection(staying, newSession);
    if (base === null) return null;
    const matchNotes = staying
      .map((row) => matchById.get(row.id))
      .filter((match): match is LoadedItemMatch => match !== undefined)
      .map((match) =>
        el(
          "li",
          currentMatch !== null &&
            currentMatch.section === "retained" &&
            currentMatch.id === match.id
            ? { "aria-current": "true", "data-current-match": "true" }
            : {},
          matchSummaryText(match),
        ),
      );
    if (matchNotes.length === 0) return base;
    return el(
      "section",
      {},
      ...base.children,
      el("ul", { "aria-label": "Retained matches" }, ...matchNotes),
    );
  }

  return el(
    "section",
    {},
    el("h2", {}, "Unloaded, but still counting"),
    el("p", {}, "A new session clears them."),
    el(
      "ul",
      {},
      ...staying.map((row) => {
        const match = matchById.get(row.id);
        const isCurrent =
          currentMatch !== null &&
          currentMatch.section === "retained" &&
          currentMatch.id === row.id;
        const attrs: Record<string, string | true> = {};
        if (match !== undefined) {
          attrs["data-match-position"] = String(match.matchPosition);
        }
        if (isCurrent) {
          attrs["aria-current"] = "true";
          attrs["data-current-match"] = "true";
        }
        return el(
          "li",
          attrs,
          rowText(row),
          ...(match !== undefined
            ? [
                " ",
                el(
                  "small",
                  {},
                  `(match ${match.matchPosition} of ${match.matchTotal}, position ${match.sectionPosition} of ${match.sectionTotal})`,
                ),
              ]
            : []),
        );
      }),
    ),
  );
}

function renderNavigationView(
  snapshot: LoadedSnapshot,
  query: string,
  matches: readonly LoadedItemMatch[],
  currentIndex: number | null,
  notice: string | null,
  newSession?: NewSessionSupport,
): PickerView {
  const loaded = sortBySize(snapshot.loaded);
  const staying = sortBySize(snapshot.staying);
  const loadedMatchById = new Map<string, LoadedItemMatch>();
  const retainedMatchById = new Map<string, LoadedItemMatch>();
  for (const match of matches) {
    if (match.section === "loaded") loadedMatchById.set(match.id, match);
    else retainedMatchById.set(match.id, match);
  }

  const currentMatch =
    currentIndex !== null ? (matches[currentIndex] ?? null) : null;

  const body: ViewNode[] = [warningSection(snapshot.warning)];
  if (notice !== null) {
    body.push(el("p", { role: "status" }, notice));
  }
  body.push(searchSection(query, matches, currentIndex));
  body.push(renderLoadedList(loaded, loadedMatchById, currentMatch));

  const retained = renderRetainedList(
    staying,
    retainedMatchById,
    currentMatch,
    newSession,
  );
  if (retained !== null) {
    body.push(retained);
  }

  let announcement = notice;
  if (newSession !== undefined) {
    const retainedNote = retainedAnnouncement(staying);
    if (retainedNote !== null) {
      announcement =
        announcement === null
          ? retainedNote
          : `${announcement} ${retainedNote}`;
    }
  }

  return {
    title: "Loaded items",
    body,
    announcement,
  };
}

function unavailableView(outcome: string): PickerView {
  const notice = `${outcome} The updated size and score data are unavailable. Refresh to read the current state.`;
  return {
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
  };
}

/**
 * Creates a navigation controller for finding named items in the largest-first
 * unload view without changing row order or losing the full score warning.
 */
export function createLoadedItemNameNavigation(
  deps: UnloadDeps,
): LoadedItemNameNavigation {
  let query = "";
  let matches: LoadedItemMatch[] = [];
  let currentIndex: number | null = null;
  let currentId: string | null = null;
  let lastSnapshot: LoadedSnapshot | null = null;
  let readFailed = false;
  let operationQueue: Promise<void> = Promise.resolve();
  let lastView: PickerView = {
    title: "Loaded items",
    body: [
      el("p", {}, "Load the current snapshot to browse and search items."),
      actionForm(
        REFRESH_LOADED_ITEMS_ACTION,
        {},
        el("button", { type: "submit" }, "Refresh loaded items and score"),
      ),
    ],
    announcement: null,
  };

  // Single stable wrapper preserves handleUnload's WeakMap deduplication.
  const trackedDeps: UnloadDeps = {
    async read() {
      try {
        const snapshot = await deps.read();
        lastSnapshot = snapshot;
        readFailed = false;
        return snapshot;
      } catch (err) {
        readFailed = true;
        throw err;
      }
    },
    unload(id) {
      return deps.unload(id);
    },
    ...(deps.newSession !== undefined ? { newSession: deps.newSession } : {}),
  };

  function currentState(): LoadedItemNameNavigationState {
    const currentMatch =
      currentIndex !== null ? (matches[currentIndex] ?? null) : null;
    return {
      query,
      matches: [...matches],
      currentIndex,
      currentMatch,
      snapshot: lastSnapshot,
      view: lastView,
    };
  }

  function reconcileMatches(
    snapshot: LoadedSnapshot,
    preferredId: string | null,
    preferredIndex: number | null,
  ): { disappeared: boolean } {
    matches = findLoadedItemMatches(snapshot, query);
    if (matches.length === 0) {
      const disappeared = preferredId !== null;
      currentIndex = null;
      currentId = null;
      return { disappeared };
    }
    if (preferredId !== null) {
      const foundIdx = matches.findIndex((m) => m.id === preferredId);
      if (foundIdx !== -1) {
        currentIndex = foundIdx;
        currentId = matches[foundIdx]!.id;
        return { disappeared: false };
      }
      const clamped =
        preferredIndex !== null
          ? Math.min(Math.max(0, preferredIndex), matches.length - 1)
          : 0;
      currentIndex = clamped;
      currentId = matches[clamped]!.id;
      return { disappeared: true };
    }
    currentIndex = 0;
    currentId = matches[0]!.id;
    return { disappeared: false };
  }

  function refreshNotice(
    prefix: string | null,
    disappeared: boolean,
  ): string | null {
    const parts: string[] = [];
    if (prefix !== null) parts.push(prefix);
    if (disappeared) {
      parts.push("The previously selected match is no longer present.");
    }
    const currentMatch =
      currentIndex !== null ? (matches[currentIndex] ?? null) : null;
    if (currentMatch !== null) {
      parts.push(matchSummaryText(currentMatch));
    } else if (query.trim() !== "") {
      parts.push(`No items match "${query.trim()}".`);
    }
    return parts.length === 0 ? null : parts.join(" ");
  }

  async function readFreshSnapshot(): Promise<LoadedSnapshot | null> {
    try {
      return await trackedDeps.read();
    } catch {
      return null;
    }
  }

  async function refresh(): Promise<LoadedItemNameNavigationState> {
    const snapshot = await readFreshSnapshot();
    if (snapshot === null) {
      lastView = unavailableView("Refresh failed.");
      return currentState();
    }
    const { disappeared } = reconcileMatches(snapshot, currentId, currentIndex);
    const baseParts = [
      "Loaded items and score refreshed.",
      scoreWarningText(snapshot.warning),
    ];
    if (deps.newSession === undefined) {
      const stayingNames = sortBySize(snapshot.staying).map((r) => r.name);
      if (stayingNames.length > 0) {
        baseParts.push(`Still counting: ${stayingNames.join(", ")}.`);
      }
    }
    lastView = renderNavigationView(
      snapshot,
      query,
      matches,
      currentIndex,
      refreshNotice(baseParts.join(" "), disappeared),
      deps.newSession,
    );
    return currentState();
  }

  async function handle(
    values: ActionValues,
  ): Promise<LoadedItemNameNavigationState> {
    const actionResult = readSingleString(values, "action");
    if (!actionResult.ok || !actionResult.present) {
      const snapshot = await readFreshSnapshot();
      if (snapshot === null) {
        lastView = unavailableView("Action failed.");
        return currentState();
      }
      reconcileMatches(snapshot, currentId, currentIndex);
      lastView = renderNavigationView(
        snapshot,
        query,
        matches,
        currentIndex,
        "Choose a valid action.",
        deps.newSession,
      );
      return currentState();
    }

    const action = actionResult.value;

    if (action === FIND_LOADED_ITEM_ACTION) {
      const queryResult = readSingleString(values, "query");
      const snapshot = await readFreshSnapshot();
      if (snapshot === null) {
        lastView = unavailableView("Search failed.");
        return currentState();
      }
      if (!queryResult.ok) {
        reconcileMatches(snapshot, currentId, currentIndex);
        lastView = renderNavigationView(
          snapshot,
          query,
          matches,
          currentIndex,
          "Enter one search term.",
          deps.newSession,
        );
        return currentState();
      }
      query = queryResult.present ? queryResult.value : "";
      const normalized = normalizeQuery(query);
      if (normalized === "") {
        matches = [];
        currentIndex = null;
        currentId = null;
        lastView = renderNavigationView(
          snapshot,
          query,
          matches,
          currentIndex,
          "Enter an item name to search.",
          deps.newSession,
        );
        return currentState();
      }
      reconcileMatches(snapshot, null, null);
      const notice =
        matches.length === 0
          ? `No items match "${query.trim()}".`
          : matchSummaryText(matches[0]!);
      lastView = renderNavigationView(
        snapshot,
        query,
        matches,
        currentIndex,
        notice,
        deps.newSession,
      );
      return currentState();
    }

    if (action === CLEAR_LOADED_ITEM_SEARCH_ACTION) {
      const snapshot = await readFreshSnapshot();
      if (snapshot === null) {
        lastView = unavailableView("Refresh failed.");
        return currentState();
      }
      query = "";
      matches = [];
      currentIndex = null;
      currentId = null;
      lastView = renderNavigationView(
        snapshot,
        query,
        matches,
        currentIndex,
        "Search cleared.",
        deps.newSession,
      );
      return currentState();
    }

    if (
      action === PREVIOUS_LOADED_ITEM_MATCH_ACTION ||
      action === NEXT_LOADED_ITEM_MATCH_ACTION
    ) {
      const snapshot = await readFreshSnapshot();
      if (snapshot === null) {
        lastView = unavailableView("Navigation failed.");
        return currentState();
      }
      const queryResult = readSingleString(values, "query");
      if (queryResult.ok && queryResult.present) {
        query = queryResult.value;
      }
      if (normalizeQuery(query) === "") {
        matches = [];
        currentIndex = null;
        currentId = null;
        lastView = renderNavigationView(
          snapshot,
          query,
          matches,
          currentIndex,
          "Enter an item name to search.",
          deps.newSession,
        );
        return currentState();
      }

      const prevId = currentId;
      const prevIdx = currentIndex;
      const { disappeared } = reconcileMatches(snapshot, prevId, prevIdx);
      if (matches.length === 0) {
        lastView = renderNavigationView(
          snapshot,
          query,
          matches,
          currentIndex,
          disappeared
            ? "The previously selected match is no longer present. No remaining matches."
            : `No items match "${query.trim()}".`,
          deps.newSession,
        );
        return currentState();
      }

      let boundaryNote: string | null = null;
      if (!disappeared && currentIndex !== null) {
        if (action === PREVIOUS_LOADED_ITEM_MATCH_ACTION) {
          if (currentIndex > 0) {
            currentIndex -= 1;
            currentId = matches[currentIndex]!.id;
          } else {
            boundaryNote = "Already at the first match.";
          }
        } else {
          if (currentIndex + 1 < matches.length) {
            currentIndex += 1;
            currentId = matches[currentIndex]!.id;
          } else {
            boundaryNote = "Already at the last match.";
          }
        }
      }

      lastView = renderNavigationView(
        snapshot,
        query,
        matches,
        currentIndex,
        refreshNotice(boundaryNote, disappeared),
        deps.newSession,
      );
      return currentState();
    }

    if (action === REFRESH_LOADED_ITEMS_ACTION) {
      return refresh();
    }

    if (action === "unload") {
      const itemResult = readSingleString(values, "item");
      const targetId =
        itemResult.ok && itemResult.present ? itemResult.value : null;
      let unloadView: PickerView;
      try {
        unloadView = await handleUnload(values, trackedDeps);
      } catch {
        lastView = unavailableView("Unload failed.");
        return currentState();
      }
      if (readFailed || lastSnapshot === null) {
        lastView = unloadView;
        return currentState();
      }

      const snapshot = lastSnapshot;
      const unloadNotice = unloadView.announcement;
      const freshMatches = findLoadedItemMatches(snapshot, query);
      const targetMatch =
        targetId !== null
          ? freshMatches.find((m) => m.id === targetId)
          : undefined;

      let extraNote: string | null = null;
      if (targetMatch !== undefined) {
        matches = freshMatches;
        currentIndex = targetMatch.matchIndex;
        currentId = targetMatch.id;
        if (targetMatch.section === "retained") {
          extraNote = `Moved to the same item in ${sectionLabel("retained")}. ${matchSummaryText(targetMatch)}`;
        } else {
          extraNote = matchSummaryText(targetMatch);
        }
      } else {
        const { disappeared } = reconcileMatches(
          snapshot,
          currentId,
          currentIndex,
        );
        const currentMatch =
          currentIndex !== null ? (matches[currentIndex] ?? null) : null;
        if (disappeared && currentMatch !== null) {
          extraNote = `The previous match is no longer present. ${matchSummaryText(currentMatch)}`;
        } else if (disappeared) {
          extraNote = "The previous match is no longer present.";
        }
      }

      const noticeParts = [unloadNotice, extraNote].filter(
        (part): part is string => part !== null && part !== "",
      );
      lastView = renderNavigationView(
        snapshot,
        query,
        matches,
        currentIndex,
        noticeParts.length === 0 ? null : noticeParts.join(" "),
        deps.newSession,
      );
      return currentState();
    }

    let refusalView: PickerView;
    try {
      refusalView = await handleUnload(values, trackedDeps);
    } catch {
      lastView = unavailableView("Action failed.");
      return currentState();
    }
    if (readFailed || lastSnapshot === null) {
      lastView = refusalView;
      return currentState();
    }
    reconcileMatches(lastSnapshot, currentId, currentIndex);
    lastView = renderNavigationView(
      lastSnapshot,
      query,
      matches,
      currentIndex,
      refusalView.announcement,
      deps.newSession,
    );
    return currentState();
  }

  function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = operationQueue.then(operation, operation);
    operationQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  return {
    refresh: () => enqueue(refresh),
    handle: (values) => enqueue(() => handle(values)),
    view: () => lastView,
    state: currentState,
  };
}

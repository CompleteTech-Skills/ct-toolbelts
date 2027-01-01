import { actionForm, el } from "./picker-view.ts";
import type {
  ActionValues,
  PickerView,
  ViewElement,
  ViewNode,
} from "./picker-view.ts";
import { retainedAnnouncement } from "./retained-items.ts";
import type { NewSessionSupport, RetainedItem } from "./retained-items.ts";
import { buildRetainedItemsByUnloadRoundView } from "./retained-items-by-unload-round.ts";
import type { RetainedUnloadHistory } from "./retained-items-by-unload-round.ts";
import {
  CLEAR_RETAINED_ITEMS_FILTER_ACTION,
  FILTER_RETAINED_ITEMS_ACTION,
  filterRetainedItems,
} from "./retained-items-name-lookup.ts";
import type {
  RetainedItemsFilter,
  RetainedItemsLookupResult,
  RetainedKindFilter,
} from "./retained-items-name-lookup.ts";
import type { SessionObservation } from "./retained-session-clearance.ts";

export type RetainedNameRoundRow = {
  readonly item: RetainedItem;
  readonly suffix: string;
  readonly label: string;
  readonly unloadRound: number | null;
};

export type RetainedNameRoundViewState = {
  readonly result: RetainedItemsLookupResult;
  readonly rows: readonly RetainedNameRoundRow[];
  readonly historyComplete: boolean;
  readonly newSession: NewSessionSupport;
  readonly view: PickerView;
  readonly sessionTriggered: false;
};

export type RetainedNameRoundViewInput = {
  readonly snapshot: SessionObservation;
  readonly history: RetainedUnloadHistory | null;
  readonly newSession: NewSessionSupport;
  readonly filter?: Partial<RetainedItemsFilter>;
  readonly notice?: string | null;
};

export type RetainedNameRoundViewOptions = {
  readonly snapshot: SessionObservation;
  readonly history: RetainedUnloadHistory | null;
  readonly newSession: NewSessionSupport;
  readonly initialFilter?: Partial<RetainedItemsFilter>;
};

export type RetainedNameRoundViewUpdate = {
  readonly snapshot: SessionObservation;
  readonly history?: RetainedUnloadHistory | null;
  readonly newSession?: NewSessionSupport;
};

export type RetainedNameRoundViewController = {
  state(): RetainedNameRoundViewState;
  view(): PickerView;
  handle(values: ActionValues): RetainedNameRoundViewState;
  update(next: RetainedNameRoundViewUpdate): RetainedNameRoundViewState;
};

const EMPTY_FILTER: RetainedItemsFilter = { query: "", kind: "all" };
const VIEW_TITLE = "Retained items by name and unload round";

function isKindFilter(value: string): value is RetainedKindFilter {
  return value === "all" || value === "skill" || value === "tool";
}

function normalizeFilter(
  input?: Partial<RetainedItemsFilter>,
): RetainedItemsFilter {
  const query = typeof input?.query === "string" ? input.query : "";
  const kind =
    typeof input?.kind === "string" && isKindFilter(input.kind)
      ? input.kind
      : "all";
  return { query, kind };
}

function isFilterActive(filter: RetainedItemsFilter): boolean {
  return filter.query.trim() !== "" || filter.kind !== "all";
}

function isHistoryComplete(
  sessionId: string,
  history: RetainedUnloadHistory | null,
): boolean {
  return (
    history?.complete === true &&
    sessionId.trim() !== "" &&
    history.sessionId === sessionId
  );
}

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

function filterDescription(filter: RetainedItemsFilter): string {
  const parts: string[] = [];
  const trimmed = filter.query.trim();
  if (trimmed !== "") {
    parts.push(`name "${trimmed}"`);
  }
  if (filter.kind !== "all") {
    parts.push(`kind "${filter.kind}"`);
  }
  return parts.join(" and ");
}

function countLabel(count: number): string {
  return count === 1
    ? "1 unloaded item still occupies context."
    : `${count} unloaded items still occupy context.`;
}

function statusSummary(result: RetainedItemsLookupResult): string {
  if (result.status === "empty") {
    return "No unloaded items remain in context.";
  }
  if (result.status === "no-matches") {
    return `No retained items match ${filterDescription(result.filter)}. ${countLabel(result.totalCount)}`;
  }
  if (isFilterActive(result.filter)) {
    return `Showing ${result.matchCount} of ${result.totalCount} retained items matching ${filterDescription(result.filter)}. ${countLabel(result.totalCount)}`;
  }
  return countLabel(result.totalCount);
}

function offerScopeText(result: RetainedItemsLookupResult): string {
  if (result.totalCount === 1) {
    return `Starting a new session clears all retained items (1 item, ${result.totalTokens} tokens estimated), not just the current view.`;
  }
  if (isFilterActive(result.filter)) {
    const hiddenCount = result.totalCount - result.matchCount;
    const hiddenLabel = hiddenCount === 1 ? "1 item" : `${hiddenCount} items`;
    return `Starting a new session clears all ${result.totalCount} retained items (${result.totalTokens} tokens estimated), including ${hiddenLabel} outside the current filter.`;
  }
  return `Starting a new session clears all ${result.totalCount} retained items (${result.totalTokens} tokens estimated).`;
}

function newSessionOffer(
  newSession: NewSessionSupport,
  result: RetainedItemsLookupResult,
): ViewElement {
  const scope = el(
    "p",
    { id: "retained-name-round-offer-scope" },
    offerScopeText(result),
  );
  return newSession.supported
    ? actionForm(
        "new-session",
        { confirm: "yes" },
        el("button", { type: "submit" }, "Start a new session"),
        el("p", {}, "The new session starts without this conversation."),
        scope,
      )
    : el(
        "div",
        {},
        el("p", {}, newSession.reason),
        el("p", {}, "Start a new session in your agent."),
        scope,
      );
}

function buildFilterForm(filter: RetainedItemsFilter): ViewNode[] {
  const controls: ViewNode[] = [
    actionForm(
      FILTER_RETAINED_ITEMS_ACTION,
      {},
      el("label", { for: "retained-name-round-query" }, "Item name"),
      el("input", {
        id: "retained-name-round-query",
        type: "search",
        name: "query",
        value: filter.query,
      }),
      el("label", { for: "retained-name-round-kind" }, "Item kind"),
      el(
        "select",
        { id: "retained-name-round-kind", name: "kind" },
        el(
          "option",
          filter.kind === "all"
            ? { value: "all", selected: true }
            : { value: "all" },
          "All kinds",
        ),
        el(
          "option",
          filter.kind === "skill"
            ? { value: "skill", selected: true }
            : { value: "skill" },
          "Skills",
        ),
        el(
          "option",
          filter.kind === "tool"
            ? { value: "tool", selected: true }
            : { value: "tool" },
          "Tools",
        ),
      ),
      el(
        "button",
        { type: "submit", id: "retained-name-round-submit" },
        "Filter retained items",
      ),
    ),
  ];

  if (isFilterActive(filter)) {
    controls.push(
      actionForm(
        CLEAR_RETAINED_ITEMS_FILTER_ACTION,
        {},
        el(
          "button",
          { type: "submit", id: "retained-name-round-clear" },
          "Clear filter",
        ),
      ),
    );
  }

  return controls;
}

/**
 * Join `retained-items-name-lookup` results with `retained-items-by-unload-round`
 * rows by exact `kind:id` identity within the current session. Never starts a
 * session or alters the retained load score.
 */
export function buildRetainedNameRoundView(
  input: RetainedNameRoundViewInput,
): RetainedNameRoundViewState {
  const { snapshot, history, newSession, notice = null } = input;
  const filter = normalizeFilter(input.filter);
  const result = filterRetainedItems(snapshot.items, filter);
  const roundView = buildRetainedItemsByUnloadRoundView({
    snapshot,
    history,
    newSession,
  });
  const historyComplete = isHistoryComplete(snapshot.sessionId, history);

  const roundByIdentity = new Map<string, number | null>();
  for (const row of roundView.rows) {
    roundByIdentity.set(`${row.item.kind}:${row.item.id}`, row.unloadRound);
  }

  const rows: RetainedNameRoundRow[] = result.matches.map((match) => ({
    item: match.item,
    suffix: match.suffix,
    label: match.label,
    unloadRound:
      roundByIdentity.get(`${match.item.kind}:${match.item.id}`) ?? null,
  }));

  const summary = statusSummary(result);
  const body: ViewNode[] = [
    el("h2", {}, "Still in the conversation"),
    el("p", { role: "status", id: "retained-name-round-status" }, summary),
  ];

  if (notice !== null && notice.trim() !== "") {
    body.push(
      el("p", { role: "status", id: "retained-name-round-notice" }, notice),
    );
  }

  if (result.status === "empty") {
    return {
      result,
      rows: [],
      historyComplete,
      newSession,
      sessionTriggered: false,
      view: {
        title: VIEW_TITLE,
        body,
        announcement:
          notice !== null && notice.trim() !== ""
            ? `${notice} ${summary}`
            : summary,
      },
    };
  }

  body.push(
    el(
      "p",
      {},
      "These items were unloaded, still use context and still count in the load score until a new session starts.",
    ),
  );
  body.push(
    el(
      "p",
      { id: "retained-name-round-score-total" },
      `Total retained: ${result.totalCount} (${result.totalTokens} tokens estimated).`,
    ),
  );

  if (!historyComplete) {
    body.push(
      el(
        "p",
        { id: "retained-name-round-history-status" },
        "Unload round history is incomplete; unload rounds are shown as unknown.",
      ),
    );
  }

  body.push(...buildFilterForm(result.filter));

  if (result.status === "matches") {
    const listItems = rows.map(({ item, suffix, unloadRound }) => {
      const roundLabel =
        unloadRound === null
          ? "Unload round unknown."
          : `Unloaded in round ${unloadRound}.`;
      return el(
        "li",
        {},
        suffix
          ? el("strong", {}, item.kind, ": ", item.name, suffix)
          : el("strong", {}, item.kind, ": ", item.name),
        el("p", {}, `about ${item.tokens} tokens (estimate)`),
        el("p", {}, "Unloaded, still in context"),
        el("p", {}, roundLabel),
      );
    });
    body.push(
      el("ul", { "aria-label": "Matching retained items" }, ...listItems),
    );
  }

  body.push(newSessionOffer(newSession, result));

  const baseAnnouncement = retainedAnnouncement(result.retained);
  const announcementParts = [
    notice !== null && notice.trim() !== "" ? notice : null,
    summary,
    result.status === "no-matches" ? baseAnnouncement : null,
  ].filter((part): part is string => part !== null && part !== "");

  return {
    result,
    rows,
    historyComplete,
    newSession,
    sessionTriggered: false,
    view: {
      title: VIEW_TITLE,
      body,
      announcement:
        announcementParts.length > 0 ? announcementParts.join(" ") : null,
    },
  };
}

/**
 * Stateful lookup controller combining name lookup and unload rounds within the
 * current session. Clears previous history when the session ID changes without
 * a replacement history. Never starts sessions or mutates retained scores.
 */
export function createRetainedNameRoundView(
  options: RetainedNameRoundViewOptions,
): RetainedNameRoundViewController {
  let currentSnapshot: SessionObservation = {
    sessionId: options.snapshot.sessionId,
    items: [...options.snapshot.items],
  };
  let currentHistory: RetainedUnloadHistory | null = options.history;
  let currentNewSession: NewSessionSupport = options.newSession;
  let currentFilter: RetainedItemsFilter = normalizeFilter(
    options.initialFilter,
  );
  let lastState = buildRetainedNameRoundView({
    snapshot: currentSnapshot,
    history: currentHistory,
    newSession: currentNewSession,
    filter: currentFilter,
  });

  function rebuild(notice: string | null): RetainedNameRoundViewState {
    lastState = buildRetainedNameRoundView({
      snapshot: currentSnapshot,
      history: currentHistory,
      newSession: currentNewSession,
      filter: currentFilter,
      notice,
    });
    return lastState;
  }

  return {
    state: () => lastState,
    view: () => lastState.view,
    update(next) {
      const sessionChanged =
        next.snapshot.sessionId !== currentSnapshot.sessionId;
      currentSnapshot = {
        sessionId: next.snapshot.sessionId,
        items: [...next.snapshot.items],
      };
      if (next.history !== undefined) {
        currentHistory = next.history;
      } else if (sessionChanged) {
        currentHistory = null;
      }
      if (next.newSession !== undefined) {
        currentNewSession = next.newSession;
      }
      return rebuild(
        sessionChanged
          ? "Session changed; showing retained items for the current session."
          : null,
      );
    },
    handle(values) {
      const actionResult = readSingleString(values, "action");
      if (!actionResult.ok || !actionResult.present) {
        return rebuild("Choose a valid filter action.");
      }

      if (actionResult.value === CLEAR_RETAINED_ITEMS_FILTER_ACTION) {
        currentFilter = EMPTY_FILTER;
        return rebuild("Filter cleared.");
      }

      if (actionResult.value === FILTER_RETAINED_ITEMS_ACTION) {
        const queryResult = readSingleString(values, "query");
        const kindResult = readSingleString(values, "kind");
        if (!queryResult.ok) {
          return rebuild("Enter one item name.");
        }
        if (!kindResult.ok) {
          return rebuild("Choose one item kind.");
        }
        const nextKind = kindResult.present ? kindResult.value : "all";
        if (!isKindFilter(nextKind)) {
          return rebuild("Choose all, skill, or tool.");
        }
        currentFilter = {
          query: queryResult.present ? queryResult.value : "",
          kind: nextKind,
        };
        return rebuild(null);
      }

      return rebuild("This view does not start a session.");
    },
  };
}

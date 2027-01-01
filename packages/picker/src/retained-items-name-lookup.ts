import { actionForm, el } from "./picker-view.ts";
import type {
  ActionValues,
  PickerView,
  ViewElement,
  ViewNode,
} from "./picker-view.ts";
import { findRetained, retainedAnnouncement } from "./retained-items.ts";
import type {
  ItemInSession,
  NewSessionSupport,
  RetainedItem,
} from "./retained-items.ts";

export const FILTER_RETAINED_ITEMS_ACTION = "filter-retained-items";
export const CLEAR_RETAINED_ITEMS_FILTER_ACTION = "clear-retained-items-filter";

export type RetainedKindFilter = "all" | RetainedItem["kind"];

export type RetainedItemsFilter = {
  readonly query: string;
  readonly kind: RetainedKindFilter;
};

export type RetainedLookupStatus = "empty" | "no-matches" | "matches";

export type DisambiguatedRetainedRow = {
  readonly item: RetainedItem;
  readonly suffix: string;
  readonly label: string;
};

export type RetainedItemsLookupResult = {
  readonly status: RetainedLookupStatus;
  readonly filter: RetainedItemsFilter;
  readonly retained: readonly RetainedItem[];
  readonly matches: readonly DisambiguatedRetainedRow[];
  readonly totalCount: number;
  readonly matchCount: number;
  readonly totalTokens: number;
};

export type RetainedItemsLookupState = {
  readonly result: RetainedItemsLookupResult;
  readonly newSession: NewSessionSupport;
  readonly view: PickerView;
  readonly sessionTriggered: false;
};

export type RetainedItemsLookupOptions = {
  readonly items: readonly ItemInSession[];
  readonly newSession: NewSessionSupport;
  readonly initialFilter?: Partial<RetainedItemsFilter>;
};

export type RetainedItemsLookup = {
  state(): RetainedItemsLookupState;
  view(): PickerView;
  handle(values: ActionValues): RetainedItemsLookupState;
  update(
    items: readonly ItemInSession[],
    newSession?: NewSessionSupport,
  ): RetainedItemsLookupState;
};

const EMPTY_FILTER: RetainedItemsFilter = { query: "", kind: "all" };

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

function disambiguateRows(
  retained: readonly RetainedItem[],
): DisambiguatedRetainedRow[] {
  const counts = new Map<RetainedItem["kind"], Map<string, number>>();
  for (const item of retained) {
    let byName = counts.get(item.kind);
    if (!byName) {
      byName = new Map<string, number>();
      counts.set(item.kind, byName);
    }
    byName.set(item.name, (byName.get(item.name) ?? 0) + 1);
  }

  const seen = new Map<RetainedItem["kind"], Map<string, number>>();
  return retained.map((item) => {
    const total = counts.get(item.kind)?.get(item.name) ?? 1;
    if (total <= 1) {
      return { item, suffix: "", label: `${item.kind}: ${item.name}` };
    }
    let byName = seen.get(item.kind);
    if (!byName) {
      byName = new Map<string, number>();
      seen.set(item.kind, byName);
    }
    const index = (byName.get(item.name) ?? 0) + 1;
    byName.set(item.name, index);
    const suffix = ` (${index} of ${total})`;
    return { item, suffix, label: `${item.kind}: ${item.name}${suffix}` };
  });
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

function newSessionOffer(newSession: NewSessionSupport): ViewElement {
  return newSession.supported
    ? actionForm(
        "new-session",
        { confirm: "yes" },
        el("button", { type: "submit" }, "Start a new session"),
        el("p", {}, "The new session starts without this conversation."),
      )
    : el(
        "div",
        {},
        el("p", {}, newSession.reason),
        el("p", {}, "Start a new session in your agent."),
      );
}

/**
 * Filter `findRetained` output by case-insensitive name substring and item kind
 * while keeping total count, token sum, and per-row disambiguation intact.
 */
export function filterRetainedItems(
  items: readonly ItemInSession[],
  inputFilter: Partial<RetainedItemsFilter> = EMPTY_FILTER,
): RetainedItemsLookupResult {
  const filter = normalizeFilter(inputFilter);
  const retained = findRetained(items);
  const disambiguated = disambiguateRows(retained);
  const totalCount = retained.length;
  const totalTokens = retained.reduce((sum, item) => sum + item.tokens, 0);

  if (totalCount === 0) {
    return {
      status: "empty",
      filter,
      retained,
      matches: [],
      totalCount: 0,
      matchCount: 0,
      totalTokens: 0,
    };
  }

  const needle = filter.query.trim().toLowerCase();
  const matches = disambiguated.filter(({ item }) => {
    if (filter.kind !== "all" && item.kind !== filter.kind) {
      return false;
    }
    if (needle !== "" && !item.name.toLowerCase().includes(needle)) {
      return false;
    }
    return true;
  });

  return {
    status: matches.length === 0 ? "no-matches" : "matches",
    filter,
    retained,
    matches,
    totalCount,
    matchCount: matches.length,
    totalTokens,
  };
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

function buildFilterForm(filter: RetainedItemsFilter): ViewNode[] {
  const controls: ViewNode[] = [
    actionForm(
      FILTER_RETAINED_ITEMS_ACTION,
      {},
      el("label", { for: "retained-lookup-query" }, "Item name"),
      el("input", {
        id: "retained-lookup-query",
        type: "search",
        name: "query",
        value: filter.query,
      }),
      el("label", { for: "retained-lookup-kind" }, "Item kind"),
      el(
        "select",
        { id: "retained-lookup-kind", name: "kind" },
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
        { type: "submit", id: "retained-lookup-submit" },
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
          { type: "submit", id: "retained-lookup-clear" },
          "Clear filter",
        ),
      ),
    );
  }

  return controls;
}

/**
 * Build an accessible, keyboard-operable PickerView over a retained-items lookup
 * result. Keeps the total retained count and new-session offer visible whenever
 * any retained item remains, even when the current search has no matches.
 */
export function buildRetainedItemsLookupView(
  result: RetainedItemsLookupResult,
  newSession: NewSessionSupport,
  notice: string | null = null,
): PickerView {
  const summary = statusSummary(result);
  const body: ViewNode[] = [
    el("h2", {}, "Still in the conversation"),
    el("p", { role: "status", id: "retained-lookup-status" }, summary),
  ];

  if (notice !== null && notice.trim() !== "") {
    body.push(
      el("p", { role: "status", id: "retained-lookup-notice" }, notice),
    );
  }

  if (result.status === "empty") {
    return {
      title: "Still in the conversation",
      body,
      announcement:
        notice !== null && notice.trim() !== ""
          ? `${notice} ${summary}`
          : summary,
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
      { id: "retained-lookup-score-total" },
      `Total retained: ${result.totalCount} (${result.totalTokens} tokens estimated).`,
    ),
  );
  body.push(...buildFilterForm(result.filter));

  if (result.status === "matches") {
    const rows = result.matches.map(({ item, suffix }) =>
      el(
        "li",
        {},
        suffix
          ? el("strong", {}, item.kind, ": ", item.name, suffix)
          : el("strong", {}, item.kind, ": ", item.name),
        el("p", {}, `about ${item.tokens} tokens (estimate)`),
        el("p", {}, "Unloaded, still in context"),
      ),
    );
    body.push(el("ul", { "aria-label": "Matching retained items" }, ...rows));
  }

  body.push(newSessionOffer(newSession));

  const baseAnnouncement = retainedAnnouncement(result.retained);
  const announcementParts = [
    notice !== null && notice.trim() !== "" ? notice : null,
    summary,
    result.status === "no-matches" ? baseAnnouncement : null,
  ].filter((part): part is string => part !== null && part !== "");

  return {
    title: "Still in the conversation",
    body,
    announcement:
      announcementParts.length > 0 ? announcementParts.join(" ") : null,
  };
}

/**
 * Stateful keyboard-operable lookup controller over `findRetained` output.
 * Narrowing or clearing the view never mutates items, never changes score
 * totals, and never triggers a session action.
 */
export function createRetainedItemsLookup(
  options: RetainedItemsLookupOptions,
): RetainedItemsLookup {
  let currentItems: readonly ItemInSession[] = [...options.items];
  let currentNewSession: NewSessionSupport = options.newSession;
  let currentFilter: RetainedItemsFilter = normalizeFilter(
    options.initialFilter,
  );
  let lastResult = filterRetainedItems(currentItems, currentFilter);
  let lastView = buildRetainedItemsLookupView(lastResult, currentNewSession);

  function snapshotState(): RetainedItemsLookupState {
    return {
      result: lastResult,
      newSession: currentNewSession,
      view: lastView,
      sessionTriggered: false,
    };
  }

  function rebuild(notice: string | null): RetainedItemsLookupState {
    lastResult = filterRetainedItems(currentItems, currentFilter);
    lastView = buildRetainedItemsLookupView(
      lastResult,
      currentNewSession,
      notice,
    );
    return snapshotState();
  }

  return {
    state: snapshotState,
    view: () => lastView,
    update(items, newSession) {
      currentItems = [...items];
      if (newSession !== undefined) {
        currentNewSession = newSession;
      }
      return rebuild(null);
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

      return rebuild("Narrowing the view does not start a session.");
    },
  };
}

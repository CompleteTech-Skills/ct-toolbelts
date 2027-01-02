import { actionForm, el } from "./picker-view.ts";
import type { PickerView, ViewElement } from "./picker-view.ts";
import { findRetained } from "./retained-items.ts";
import type {
  ItemInSession,
  NewSessionSupport,
  RetainedItem,
} from "./retained-items.ts";
import {
  composeRetainedSearchView,
  matchRetainedSearchRows,
} from "./retained-search-badges.ts";
import type {
  ResultToUsageIds,
  RetainedSearchBadge,
} from "./retained-search-badges.ts";
import { composeRetainedBeforeAfterView } from "./retained-session-before-after.ts";
import type {
  RetainedBeforeAfterView,
  RetainedDepartureReason,
} from "./retained-session-before-after.ts";
import type { ResultRow, SearchState } from "./search-view.ts";

export type RetainedBadgeSessionSnapshot = {
  readonly sessionId: string;
  readonly searchState: SearchState;
  readonly sessionItems: readonly ItemInSession[];
  readonly resultToUsageIds: ResultToUsageIds;
  readonly newSession: NewSessionSupport;
};

export type RetainedBadgeDepartureRecord = {
  readonly sessionId: string;
  readonly usageId: string;
  readonly kind: RetainedItem["kind"];
  readonly reason: RetainedDepartureReason;
};

export type RetainedSelectionEntry = {
  readonly id: string;
  readonly kind: ResultRow["kind"];
};

export type RetainedBadgeInspectionState = {
  readonly sessionId: string;
  readonly selectedBadge: RetainedSearchBadge;
  readonly selectedEntries: readonly RetainedSelectionEntry[];
  readonly previousRetained: readonly RetainedItem[];
  readonly pastDepartures: readonly RetainedBadgeDepartureRecord[];
};

export type OpenRetainedBadgeDetailOptions = {
  readonly snapshot: RetainedBadgeSessionSnapshot;
  readonly resultId: string;
  readonly previousRetained?: readonly RetainedItem[];
  readonly pastDepartures?: readonly RetainedBadgeDepartureRecord[];
};

export type OpenRetainedBadgeDetailResult =
  | {
      readonly ok: true;
      readonly state: RetainedBadgeInspectionState;
      readonly view: PickerView;
      readonly badge: RetainedSearchBadge;
      readonly beforeAfter: RetainedBeforeAfterView;
      readonly selectedIds: readonly string[];
    }
  | {
      readonly ok: false;
      readonly reason: "not-results" | "badge-not-found";
    };

export type RetainedBadgeReturnStatus =
  "still-retained" | "cleared" | "session-replaced" | "not-results";

export type RetainedBadgeReturnResult = {
  readonly status: RetainedBadgeReturnStatus;
  readonly detailCleared: boolean;
  readonly sessionReplaced: boolean;
  readonly departureReason: RetainedDepartureReason | null;
  readonly repeatDeparture: boolean;
  readonly departureHistory: readonly RetainedBadgeDepartureRecord[];
  readonly selectedIds: readonly string[];
  readonly matchedBadges: readonly RetainedSearchBadge[];
  readonly remainingRetained: readonly RetainedItem[];
  readonly beforeAfter: RetainedBeforeAfterView | null;
  readonly detailSection: ViewElement | null;
  readonly view: PickerView;
};

function identityLabel(badge: RetainedSearchBadge): string {
  return `${badge.item.kind} ${badge.item.name} (${badge.usageId})`;
}

function captureSelectedEntries(
  searchState: SearchState,
): RetainedSelectionEntry[] {
  if (searchState.state !== "results" && searchState.state !== "offline") {
    return [];
  }
  const selected = new Set(searchState.selectedIds ?? []);
  if (selected.size === 0) return [];
  const entries: RetainedSelectionEntry[] = [];
  for (const row of searchState.rows) {
    if (selected.has(row.id)) {
      entries.push({ id: row.id, kind: row.kind });
    }
  }
  return entries;
}

function reconcileSelectedIds(
  selectedEntries: readonly RetainedSelectionEntry[],
  searchState: SearchState,
): string[] {
  if (searchState.state !== "results" && searchState.state !== "offline") {
    return [];
  }
  const kindById = new Map<string, ResultRow["kind"]>();
  for (const row of searchState.rows) {
    kindById.set(row.id, row.kind);
  }
  const kept: string[] = [];
  const seen = new Set<string>();
  for (const entry of selectedEntries) {
    if (seen.has(entry.id)) continue;
    if (kindById.get(entry.id) === entry.kind) {
      seen.add(entry.id);
      kept.push(entry.id);
    }
  }
  return kept;
}

function withSelectedIds(
  searchState: SearchState,
  selectedIds: readonly string[],
): SearchState {
  if (searchState.state !== "results" && searchState.state !== "offline") {
    return searchState;
  }
  return {
    ...searchState,
    selectedIds: [...selectedIds],
  };
}

function findMatchingBadge(
  badges: readonly RetainedSearchBadge[],
  target: RetainedSearchBadge,
): RetainedSearchBadge | undefined {
  return badges.find(
    (candidate) =>
      candidate.resultId === target.resultId &&
      candidate.usageId === target.usageId &&
      candidate.item.kind === target.item.kind,
  );
}

function buildDetailSection(
  badge: RetainedSearchBadge,
  beforeAfter: RetainedBeforeAfterView,
  repeatDepartureCount: number,
): ViewElement {
  const tokensText = `about ${badge.item.tokens} ${badge.item.tokens === 1 ? "token" : "tokens"} estimate`;
  const children: ViewElement[] = [
    el("h2", {}, `Retained item: ${identityLabel(badge)}`),
    el(
      "p",
      {},
      `Unloaded, still in context (${tokensText}). This unloaded text still occupies context until a new session starts.`,
    ),
  ];
  if (repeatDepartureCount > 0) {
    children.push(
      el(
        "p",
        {},
        `Previously departed ${repeatDepartureCount} ${repeatDepartureCount === 1 ? "time" : "times"} in this session before returning to retained status.`,
      ),
    );
  }
  for (const element of beforeAfter.body) {
    children.push(element);
  }
  children.push(
    actionForm(
      "return-to-results",
      {
        resultId: badge.resultId,
        usageId: badge.usageId,
        kind: badge.item.kind,
      },
      el("button", { type: "submit" }, "Back to search results"),
    ),
  );
  return el("section", { id: "retained-badge-detail" }, ...children);
}

function describeDeparture(reason: RetainedDepartureReason): string {
  switch (reason) {
    case "reloaded":
      return "was reloaded";
    case "left-context":
      return "left context";
    case "unknown":
      return "is no longer matched in the refreshed snapshot";
  }
}

function countPriorDepartures(
  history: readonly RetainedBadgeDepartureRecord[],
  sessionId: string,
  badge: RetainedSearchBadge,
): number {
  let count = 0;
  for (const record of history) {
    if (
      record.sessionId === sessionId &&
      record.usageId === badge.usageId &&
      record.kind === badge.item.kind
    ) {
      count += 1;
    }
  }
  return count;
}

/**
 * Open the read-only before-and-after session explanation for one retained
 * search badge. Matches strictly by result ID, usage ID, and item kind; never
 * unloads an item or starts a session.
 */
export function openRetainedBadgeDetail(
  options: OpenRetainedBadgeDetailOptions,
): OpenRetainedBadgeDetailResult {
  const { snapshot, resultId } = options;
  if (
    snapshot.searchState.state !== "results" &&
    snapshot.searchState.state !== "offline"
  ) {
    return { ok: false, reason: "not-results" };
  }

  const currentRetained = findRetained(snapshot.sessionItems);
  const badges = matchRetainedSearchRows(
    snapshot.searchState.rows,
    { staying: currentRetained },
    snapshot.resultToUsageIds,
  );
  const badge = badges.find((candidate) => candidate.resultId === resultId);
  if (badge === undefined) {
    return { ok: false, reason: "badge-not-found" };
  }

  const previousRetained = options.previousRetained ?? currentRetained;
  const pastDepartures = options.pastDepartures
    ? [...options.pastDepartures]
    : [];
  const beforeAfter = composeRetainedBeforeAfterView({
    before: previousRetained,
    after: currentRetained,
    currentSnapshot: snapshot.sessionItems,
    newSession: snapshot.newSession,
  });

  const selectedEntries = captureSelectedEntries(snapshot.searchState);
  const selectedIds = selectedEntries.map((entry) => entry.id);
  const priorDepartureCount = countPriorDepartures(
    pastDepartures,
    snapshot.sessionId,
    badge,
  );
  const detailSection = buildDetailSection(
    badge,
    beforeAfter,
    priorDepartureCount,
  );

  const label = identityLabel(badge);
  const announcementParts = [
    `Inspecting ${label}: unloaded, still in context (about ${badge.item.tokens} ${badge.item.tokens === 1 ? "token" : "tokens"} estimate).`,
  ];
  if (priorDepartureCount > 0) {
    announcementParts.push(
      `Previously departed ${priorDepartureCount} ${priorDepartureCount === 1 ? "time" : "times"} in this session.`,
    );
  }
  if (beforeAfter.announcement !== null) {
    announcementParts.push(beforeAfter.announcement);
  }

  return {
    ok: true,
    state: {
      sessionId: snapshot.sessionId,
      selectedBadge: { ...badge, item: { ...badge.item } },
      selectedEntries,
      previousRetained: previousRetained.map((item) => ({ ...item })),
      pastDepartures,
    },
    view: {
      title: `Retained detail: ${badge.item.name}`,
      body: [detailSection],
      announcement: announcementParts.join(" "),
    },
    badge: { ...badge, item: { ...badge.item } },
    beforeAfter,
    selectedIds,
  };
}

/**
 * Reconcile an inspected retained badge against a refreshed snapshot when
 * returning to search results. Matches strictly by result ID, usage ID, and
 * item kind, preserves still-valid selection, clears obsolete detail, leaves
 * unrelated badges intact, and never unloads or starts a session.
 */
export function returnFromRetainedBadgeDetail(
  inspection: RetainedBadgeInspectionState,
  refreshed: RetainedBadgeSessionSnapshot,
): RetainedBadgeReturnResult {
  const refreshedRetained = findRetained(refreshed.sessionItems);
  const selectedIds = reconcileSelectedIds(
    inspection.selectedEntries,
    refreshed.searchState,
  );
  const searchResult = composeRetainedSearchView({
    searchState: withSelectedIds(refreshed.searchState, selectedIds),
    retainedSnapshot: { staying: refreshedRetained },
    resultToUsageIds: refreshed.resultToUsageIds,
    newSession: refreshed.newSession,
  });

  const label = identityLabel(inspection.selectedBadge);
  const sessionReplaced = refreshed.sessionId !== inspection.sessionId;
  const departureHistory: RetainedBadgeDepartureRecord[] = [
    ...inspection.pastDepartures,
  ];

  if (sessionReplaced) {
    const notice = `Session changed during inspection of ${label}; previous detail was cleared.`;
    const announcement =
      searchResult.view.announcement === null
        ? notice
        : `${notice} ${searchResult.view.announcement}`;
    return {
      status: "session-replaced",
      detailCleared: true,
      sessionReplaced: true,
      departureReason: null,
      repeatDeparture: false,
      departureHistory,
      selectedIds,
      matchedBadges: searchResult.matched,
      remainingRetained: searchResult.retainedItems,
      beforeAfter: null,
      detailSection: null,
      view: {
        title: searchResult.view.title,
        body: [
          el("p", { id: "retained-return-notice" }, notice),
          ...searchResult.view.body,
        ],
        announcement,
      },
    };
  }

  if (
    refreshed.searchState.state !== "results" &&
    refreshed.searchState.state !== "offline"
  ) {
    const notice = `Search results are no longer available for ${label}; previous detail was cleared.`;
    return {
      status: "not-results",
      detailCleared: true,
      sessionReplaced: false,
      departureReason: null,
      repeatDeparture: false,
      departureHistory,
      selectedIds,
      matchedBadges: [],
      remainingRetained: [],
      beforeAfter: null,
      detailSection: null,
      view: {
        title: searchResult.view.title,
        body: [
          el("p", { id: "retained-return-notice" }, notice),
          ...searchResult.view.body,
        ],
        announcement:
          searchResult.view.announcement === null
            ? notice
            : `${notice} ${searchResult.view.announcement}`,
      },
    };
  }

  const beforeAfter = composeRetainedBeforeAfterView({
    before: inspection.previousRetained,
    after: refreshedRetained,
    currentSnapshot: refreshed.sessionItems,
    newSession: refreshed.newSession,
  });

  const matchedSelected = findMatchingBadge(
    searchResult.matched,
    inspection.selectedBadge,
  );

  if (matchedSelected !== undefined) {
    const priorDepartureCount = countPriorDepartures(
      departureHistory,
      refreshed.sessionId,
      matchedSelected,
    );
    const detailSection = buildDetailSection(
      matchedSelected,
      beforeAfter,
      priorDepartureCount,
    );
    const notice = `Returned to search results for ${identityLabel(matchedSelected)}: still unloaded in context.`;
    const announcement =
      searchResult.view.announcement === null
        ? notice
        : `${notice} ${searchResult.view.announcement}`;
    return {
      status: "still-retained",
      detailCleared: false,
      sessionReplaced: false,
      departureReason: null,
      repeatDeparture: false,
      departureHistory,
      selectedIds,
      matchedBadges: searchResult.matched,
      remainingRetained: searchResult.retainedItems,
      beforeAfter,
      detailSection,
      view: {
        title: searchResult.view.title,
        body: [
          el("p", { id: "retained-return-notice" }, notice),
          ...searchResult.view.body,
        ],
        announcement,
      },
    };
  }

  const departedEntry = beforeAfter.diff.departed.find(
    (entry) =>
      entry.item.id === inspection.selectedBadge.usageId &&
      entry.item.kind === inspection.selectedBadge.item.kind,
  );
  const departureReason: RetainedDepartureReason =
    departedEntry?.reason ?? "unknown";
  const hadPriorDeparture =
    countPriorDepartures(
      departureHistory,
      refreshed.sessionId,
      inspection.selectedBadge,
    ) > 0;
  departureHistory.push({
    sessionId: refreshed.sessionId,
    usageId: inspection.selectedBadge.usageId,
    kind: inspection.selectedBadge.item.kind,
    reason: departureReason,
  });

  const repeatText = hadPriorDeparture ? " (repeat departure)" : "";
  const notice = `Detail cleared for ${label}: item ${describeDeparture(departureReason)}${repeatText}.`;
  const announcement =
    searchResult.view.announcement === null
      ? notice
      : `${notice} ${searchResult.view.announcement}`;

  return {
    status: "cleared",
    detailCleared: true,
    sessionReplaced: false,
    departureReason,
    repeatDeparture: hadPriorDeparture,
    departureHistory,
    selectedIds,
    matchedBadges: searchResult.matched,
    remainingRetained: searchResult.retainedItems,
    beforeAfter,
    detailSection: null,
    view: {
      title: searchResult.view.title,
      body: [
        el("p", { id: "retained-return-notice" }, notice),
        ...searchResult.view.body,
      ],
      announcement,
    },
  };
}

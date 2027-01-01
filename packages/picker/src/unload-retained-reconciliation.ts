import {
  loadedItemsView,
  sortBySize,
  type LoadedRow,
  type LoadedSnapshot,
} from "./loaded-items.ts";
import { el, type PickerView, type ViewElement } from "./picker-view.ts";
import type { NewSessionSupport } from "./retained-items.ts";
import { scoreWarningText, type ScoreWarning } from "./score-warning.ts";

export type ItemIdentity = {
  readonly id: string;
  readonly kind: LoadedRow["kind"];
};

export type ReconciledItem = {
  readonly row: LoadedRow;
  readonly previousTokens: number | null;
  readonly tokenDelta: number | null;
};

export type RequestedUnloadStatus =
  "removed" | "staying" | "still-loaded" | "reloaded" | "not-present";

export type RequestedUnloadOutcome = {
  readonly id: string;
  readonly kind: LoadedRow["kind"];
  readonly status: RequestedUnloadStatus;
  readonly before: LoadedRow | null;
  readonly immediate: LoadedRow | null;
  readonly refreshed: LoadedRow | null;
  readonly tokenDelta: number | null;
};

export type UnrelatedChanges = {
  readonly added: readonly LoadedRow[];
  readonly removed: readonly LoadedRow[];
  readonly resized: readonly ReconciledItem[];
};

export type UnloadRetainedReconciliationInput = {
  readonly before: LoadedSnapshot;
  readonly immediate: LoadedSnapshot | null;
  readonly refreshed: LoadedSnapshot;
  readonly requested?: ItemIdentity;
  readonly newSession?: NewSessionSupport;
};

export type UnloadRetainedReconciliation = {
  readonly hasImmediateRead: boolean;
  readonly leftContext: readonly ReconciledItem[];
  readonly stillStaying: readonly ReconciledItem[];
  readonly reloaded: readonly ReconciledItem[];
  readonly requested: RequestedUnloadOutcome | null;
  readonly unrelated: UnrelatedChanges;
  readonly totals: {
    readonly before: number;
    readonly immediate: number | null;
    readonly refreshed: number;
    readonly delta: number;
  };
  readonly warning: ScoreWarning;
  readonly summarySection: ViewElement;
  readonly announcement: string;
  readonly view: PickerView;
};

type Location = "loaded" | "staying";

type IndexedRow = {
  readonly row: LoadedRow;
  readonly location: Location;
};

type IndexedSnapshot = {
  readonly loaded: LoadedRow[];
  readonly staying: LoadedRow[];
  readonly byKey: Map<string, IndexedRow>;
  readonly totalTokens: number;
};

const SUMMARY_HEADING_ID = "unload-retained-reconciliation-heading";

function itemKey(identity: ItemIdentity): string {
  return `${identity.kind}\0${identity.id}`;
}

function indexSnapshot(
  snapshot: LoadedSnapshot,
  label: string,
): IndexedSnapshot {
  const loaded = sortBySize(snapshot.loaded);
  const staying = sortBySize(snapshot.staying);
  const byKey = new Map<string, IndexedRow>();

  for (const row of loaded) {
    const key = itemKey(row);
    if (byKey.has(key)) {
      throw new RangeError(
        `Repeated ${row.kind} id in ${label} snapshot: ${row.id}`,
      );
    }
    byKey.set(key, { row, location: "loaded" });
  }
  for (const row of staying) {
    const key = itemKey(row);
    if (byKey.has(key)) {
      throw new RangeError(
        `Repeated ${row.kind} id in ${label} snapshot: ${row.id}`,
      );
    }
    byKey.set(key, { row, location: "staying" });
  }

  const totalTokens = [...loaded, ...staying].reduce(
    (sum, row) => sum + row.tokens,
    0,
  );
  return { loaded, staying, byKey, totalTokens };
}

function sortReconciled(items: readonly ReconciledItem[]): ReconciledItem[] {
  const byKey = new Map<string, ReconciledItem>();
  for (const item of items) {
    byKey.set(itemKey(item.row), item);
  }
  return sortBySize(items.map((item) => item.row)).map((row) =>
    byKey.get(itemKey(row))!,
  );
}

function makeReconciled(
  row: LoadedRow,
  previousTokens: number | null,
): ReconciledItem {
  return {
    row: { ...row },
    previousTokens,
    tokenDelta: previousTokens === null ? null : row.tokens - previousTokens,
  };
}

function formatDelta(delta: number): string {
  return `${delta > 0 ? "+" : ""}${delta}`;
}

function describeRow(row: LoadedRow): string {
  return `${row.kind}: ${row.name} (id ${row.id}) — about ${row.tokens} tokens (estimate)`;
}

function describeReconciled(item: ReconciledItem): string {
  const { row, previousTokens, tokenDelta } = item;
  if (previousTokens !== null && tokenDelta !== null && tokenDelta !== 0) {
    return `${row.kind}: ${row.name} (id ${row.id}) — about ${row.tokens} tokens (estimate; was about ${previousTokens}, ${formatDelta(tokenDelta)})`;
  }
  return describeRow(row);
}

function requestedStatus(
  requested: ItemIdentity,
  before: IndexedSnapshot,
  immediate: IndexedSnapshot | null,
  refreshed: IndexedSnapshot,
): RequestedUnloadOutcome {
  const key = itemKey(requested);
  const beforeEntry = before.byKey.get(key) ?? null;
  const immediateEntry = immediate?.byKey.get(key) ?? null;
  const refreshedEntry = refreshed.byKey.get(key) ?? null;

  let status: RequestedUnloadStatus;
  if (refreshedEntry === null) {
    status =
      beforeEntry !== null || immediateEntry !== null
        ? "removed"
        : "not-present";
  } else if (refreshedEntry.location === "staying") {
    status = "staying";
  } else if (
    immediateEntry?.location === "staying" ||
    (immediate !== null && immediateEntry === null)
  ) {
    status = "reloaded";
  } else {
    status = "still-loaded";
  }

  const tokenDelta =
    beforeEntry !== null && refreshedEntry !== null
      ? refreshedEntry.row.tokens - beforeEntry.row.tokens
      : null;

  return {
    id: requested.id,
    kind: requested.kind,
    status,
    before: beforeEntry === null ? null : { ...beforeEntry.row },
    immediate: immediateEntry === null ? null : { ...immediateEntry.row },
    refreshed: refreshedEntry === null ? null : { ...refreshedEntry.row },
    tokenDelta,
  };
}

function requestedSummaryText(
  outcome: RequestedUnloadOutcome,
  totalDelta: number,
  hasImmediateRead: boolean,
): string {
  const label = `${outcome.kind} (id ${outcome.id})`;
  const fallingTotalNote =
    totalDelta < 0 && outcome.status !== "removed"
      ? ` Total tokens fell by ${Math.abs(totalDelta)}, which does not mean ${label} left context.`
      : "";

  switch (outcome.status) {
    case "removed":
      return `Requested item ${label} left context.`;
    case "staying": {
      const sizeNote =
        outcome.tokenDelta !== null && outcome.tokenDelta !== 0
          ? ` (about ${outcome.before!.tokens} to about ${outcome.refreshed!.tokens} tokens, ${formatDelta(outcome.tokenDelta)})`
          : "";
      return `Requested item ${label} is still staying in context${sizeNote}.${fallingTotalNote}`;
    }
    case "reloaded": {
      const sizeNote =
        outcome.tokenDelta !== null && outcome.tokenDelta !== 0
          ? ` (about ${outcome.before!.tokens} to about ${outcome.refreshed!.tokens} tokens, ${formatDelta(outcome.tokenDelta)})`
          : "";
      return `Requested item ${label} was loaded again${sizeNote}.${fallingTotalNote}`;
    }
    case "still-loaded": {
      const qualifier = hasImmediateRead
        ? "is still loaded in context"
        : "is loaded in context (immediate post-unload read missing)";
      return `Requested item ${label} ${qualifier}.${fallingTotalNote}`;
    }
    case "not-present":
      return `Requested item ${label} was not found in these snapshots.`;
  }
}

function itemListSection(
  heading: string,
  emptyText: string,
  items: readonly string[],
): ViewElement {
  return el(
    "div",
    {},
    el("h3", {}, heading),
    items.length === 0
      ? el("p", {}, emptyText)
      : el("ul", {}, ...items.map((text) => el("li", {}, text))),
  );
}

/**
 * Reconcile items initially reported as staying after an unload against a
 * later refreshed snapshot. Pure and read-only: creates no unload actions and
 * does not mutate snapshots or session state.
 */
export function reconcileUnloadRetained(
  input: UnloadRetainedReconciliationInput,
): UnloadRetainedReconciliation {
  const before = indexSnapshot(input.before, "before");
  const immediate =
    input.immediate === null
      ? null
      : indexSnapshot(input.immediate, "immediate");
  const refreshed = indexSnapshot(input.refreshed, "refreshed");
  const hasImmediateRead = immediate !== null;

  const leftContextRaw: ReconciledItem[] = [];
  const stillStayingRaw: ReconciledItem[] = [];
  const reloadedRaw: ReconciledItem[] = [];

  if (immediate !== null) {
    for (const row of immediate.staying) {
      const key = itemKey(row);
      const after = refreshed.byKey.get(key);
      if (after === undefined) {
        leftContextRaw.push(makeReconciled(row, row.tokens));
      } else if (after.location === "staying") {
        stillStayingRaw.push(makeReconciled(after.row, row.tokens));
      } else {
        reloadedRaw.push(makeReconciled(after.row, row.tokens));
      }
    }
  }

  const leftContext = sortReconciled(leftContextRaw);
  const stillStaying = sortReconciled(stillStayingRaw);
  const reloaded = sortReconciled(reloadedRaw);

  const requestedKey =
    input.requested === undefined ? null : itemKey(input.requested);
  const requested =
    input.requested === undefined
      ? null
      : requestedStatus(input.requested, before, immediate, refreshed);

  const unrelatedAddedRaw: LoadedRow[] = [];
  const unrelatedRemovedRaw: LoadedRow[] = [];
  const unrelatedResizedRaw: ReconciledItem[] = [];
  const classifiedKeys = new Set(
    [...leftContext, ...stillStaying, ...reloaded].map((item) =>
      itemKey(item.row),
    ),
  );

  for (const [key, entry] of refreshed.byKey) {
    if (key === requestedKey || classifiedKeys.has(key)) continue;
    const prev = before.byKey.get(key);
    if (prev === undefined) {
      unrelatedAddedRaw.push({ ...entry.row });
    } else if (prev.row.tokens !== entry.row.tokens) {
      unrelatedResizedRaw.push(makeReconciled(entry.row, prev.row.tokens));
    }
  }
  for (const [key, entry] of before.byKey) {
    if (key === requestedKey || classifiedKeys.has(key)) continue;
    if (!refreshed.byKey.has(key)) {
      unrelatedRemovedRaw.push({ ...entry.row });
    }
  }

  const unrelated: UnrelatedChanges = {
    added: sortBySize(unrelatedAddedRaw),
    removed: sortBySize(unrelatedRemovedRaw),
    resized: sortReconciled(unrelatedResizedRaw),
  };

  const totals = {
    before: before.totalTokens,
    immediate: immediate === null ? null : immediate.totalTokens,
    refreshed: refreshed.totalTokens,
    delta: refreshed.totalTokens - before.totalTokens,
  };

  const totalLine =
    totals.immediate === null
      ? `Estimated item tokens: ${totals.before} before unload, immediate read missing, ${totals.refreshed} after refresh (${formatDelta(totals.delta)}).`
      : `Estimated item tokens: ${totals.before} before unload, ${totals.immediate} immediately after unload, ${totals.refreshed} after refresh (${formatDelta(totals.delta)}).`;

  const warning = input.refreshed.warning;
  const warningLine = scoreWarningText(warning);

  const summaryChildren: ViewElement[] = [
    el("h2", { id: SUMMARY_HEADING_ID }, "Retained items after refresh"),
    el("p", {}, totalLine),
  ];

  if (!hasImmediateRead) {
    summaryChildren.push(
      el(
        "p",
        {},
        "The immediate post-unload read is missing, so items initially reported as staying could not be confirmed from that step. Only the pre-unload and refreshed snapshots are compared.",
      ),
    );
  }

  let requestedLine: string | null = null;
  if (requested !== null) {
    requestedLine = requestedSummaryText(
      requested,
      totals.delta,
      hasImmediateRead,
    );
    summaryChildren.push(el("p", {}, requestedLine));
  }

  if (hasImmediateRead) {
    summaryChildren.push(
      itemListSection(
        "Left context since unload",
        "None of the initially staying items have left context.",
        leftContext.map(describeReconciled),
      ),
      itemListSection(
        "Still staying in context",
        "None of the initially staying items remain in context.",
        stillStaying.map(describeReconciled),
      ),
      itemListSection(
        "Loaded again",
        "None of the initially staying items were loaded again.",
        reloaded.map(describeReconciled),
      ),
    );
  }

  const hasUnrelated =
    unrelated.added.length > 0 ||
    unrelated.removed.length > 0 ||
    unrelated.resized.length > 0;
  if (hasUnrelated) {
    const unrelatedItems = [
      ...unrelated.added.map((row) => `Added — ${describeRow(row)}`),
      ...unrelated.removed.map((row) => `Removed — ${describeRow(row)}`),
      ...unrelated.resized.map(
        (item) => `Resized — ${describeReconciled(item)}`,
      ),
    ];
    summaryChildren.push(
      itemListSection(
        "Unrelated changes",
        "No unrelated item changes.",
        unrelatedItems,
      ),
    );
  } else {
    summaryChildren.push(
      el("p", {}, "No unrelated item changes between these snapshots."),
    );
  }

  const summarySection = el(
    "section",
    { "aria-labelledby": SUMMARY_HEADING_ID },
    ...summaryChildren,
  );

  const announcementParts: string[] = [];
  if (!hasImmediateRead) {
    announcementParts.push(
      "Immediate post-unload read is missing; comparing pre-unload and refreshed snapshots.",
    );
  } else {
    announcementParts.push(
      `Retained reconciliation: ${leftContext.length} left context, ${stillStaying.length} still staying, ${reloaded.length} loaded again.`,
    );
  }
  if (requestedLine !== null) {
    announcementParts.push(requestedLine);
  }
  announcementParts.push(warningLine);
  const announcement = announcementParts.join(" ");

  const baseView = loadedItemsView(
    input.refreshed,
    undefined,
    input.newSession,
  );

  const view: PickerView = {
    title: baseView.title,
    body: [...baseView.body, summarySection],
    announcement,
  };

  return {
    hasImmediateRead,
    leftContext,
    stillStaying,
    reloaded,
    requested,
    unrelated,
    totals,
    warning,
    summarySection,
    announcement,
    view,
  };
}

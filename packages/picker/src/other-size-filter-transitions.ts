import {
  compareOtherItemSizeCorrections,
  type AmbiguousLabelEntry,
  type OtherItemSizeCorrections,
  type UnmatchedItemEntry,
} from "./other-item-size-corrections.ts";
import {
  otherItemsReportNavigationView,
  type OtherItemsBrowseKind,
  type OtherItemsBrowseSize,
  type OtherItemsReportNavigation,
} from "./other-items-report-navigation.ts";
import {
  filterOtherItems,
  type OtherItemsReport,
} from "./other-usage-summary.ts";
import type { LoadedSnapshot } from "./loaded-items.ts";
import { el, type ViewElement } from "./picker-view.ts";

export type OtherSizeFilterSnapshot = {
  readonly report: OtherItemsReport;
  readonly snapshot: LoadedSnapshot;
};

export type SizeFilterMoveReason = "newly-known" | "no-longer-reported";

export type SizeFilterMoveEntry = {
  readonly kind: "skill" | "tool";
  readonly name: string;
  readonly reason: SizeFilterMoveReason;
  readonly direction: "left" | "entered";
  readonly previousTokens: number | null;
  readonly currentTokens: number | null;
};

export type SizeFilterAmbiguousGroup = {
  readonly kind: "skill" | "tool";
  readonly name: string;
  readonly previousMatchingCount: number;
  readonly currentMatchingCount: number;
  readonly previousTotalCount: number;
  readonly currentTotalCount: number;
  readonly previousTokens: readonly (number | null)[];
  readonly currentTokens: readonly (number | null)[];
  readonly inventoryCountChanged: boolean;
};

export type SizeFilterInventoryEntry = {
  readonly kind: "skill" | "tool";
  readonly name: string;
  readonly direction: "added" | "removed";
  readonly matchingCount: number;
  readonly totalCount: number;
  readonly tokens: readonly (number | null)[];
};

export type SizeFilterTransitionCounts = {
  readonly previousMatching: number;
  readonly currentMatching: number;
  readonly movedOut: number;
  readonly movedIn: number;
  readonly inventoryRemoved: number;
  readonly inventoryAdded: number;
  readonly ambiguousGroups: number;
};

export type OtherSizeFilterTransitions =
  | {
      readonly status:
        "both-unsupported" | "became-supported" | "became-unsupported";
      readonly kind: OtherItemsBrowseKind;
      readonly size: OtherItemsBrowseSize;
      readonly comparison: OtherItemSizeCorrections;
      readonly movedOut: readonly [];
      readonly movedIn: readonly [];
      readonly inventoryRemoved: readonly [];
      readonly inventoryAdded: readonly [];
      readonly ambiguous: readonly [];
      readonly counts: null;
      readonly announcement: string;
    }
  | {
      readonly status:
        | "empty"
        | "unchanged"
        | "moved"
        | "inventory-changed"
        | "mixed"
        | "ambiguous";
      readonly kind: OtherItemsBrowseKind;
      readonly size: OtherItemsBrowseSize;
      readonly comparison: OtherItemSizeCorrections;
      readonly movedOut: readonly SizeFilterMoveEntry[];
      readonly movedIn: readonly SizeFilterMoveEntry[];
      readonly inventoryRemoved: readonly SizeFilterInventoryEntry[];
      readonly inventoryAdded: readonly SizeFilterInventoryEntry[];
      readonly ambiguous: readonly SizeFilterAmbiguousGroup[];
      readonly counts: SizeFilterTransitionCounts;
      readonly announcement: string;
    };

const SECTION_HEADING = "Changes in the filtered list";
const READ_ONLY_NOTE =
  "These transitions are read-only. They do not change the load score, and Tool Belts cannot unload these items.";

function filterReportByKind(
  report: OtherItemsReport,
  kind: OtherItemsBrowseKind,
): OtherItemsReport {
  if (!report.supported || kind === "any") {
    return report;
  }
  return {
    supported: true,
    items: report.items.filter((item) => item.kind === kind),
  };
}

function matchesSizeFilter(
  tokens: number | null,
  size: OtherItemsBrowseSize,
): boolean {
  if (size === "any") return true;
  if (size === "known") return tokens !== null;
  return tokens === null;
}

function countMatchingTokens(
  values: readonly (number | null)[],
  size: OtherItemsBrowseSize,
): number {
  let count = 0;
  for (const value of values) {
    if (matchesSizeFilter(value, size)) count += 1;
  }
  return count;
}

function countMatchingItems(
  report: OtherItemsReport,
  size: OtherItemsBrowseSize,
): number {
  if (!report.supported) return 0;
  let count = 0;
  for (const item of report.items) {
    if (matchesSizeFilter(item.tokens, size)) count += 1;
  }
  return count;
}

function sizeFilterLabel(size: OtherItemsBrowseSize): string {
  switch (size) {
    case "any":
      return "Any size";
    case "known":
      return "Known size";
    case "unknown":
      return "Unknown size";
  }
}

function kindFilterLabel(kind: OtherItemsBrowseKind): string {
  switch (kind) {
    case "any":
      return "all kinds";
    case "skill":
      return "skill";
    case "tool":
      return "tool";
  }
}

function formatFilterLabel(
  kind: OtherItemsBrowseKind,
  size: OtherItemsBrowseSize,
): string {
  return `${sizeFilterLabel(size)}, ${kindFilterLabel(kind)}`;
}

function formatItemCount(count: number): string {
  return count === 1 ? "1 item" : `${count} items`;
}

function formatTokenValue(tokens: number | null): string {
  return tokens === null
    ? "Size not known"
    : `about ${tokens} tokens (estimate)`;
}

function formatMoveLine(
  entry: SizeFilterMoveEntry,
  size: OtherItemsBrowseSize,
): string {
  const filter = sizeFilterLabel(size);
  const label = `${entry.kind} ${entry.name}`;
  if (entry.direction === "left") {
    if (entry.reason === "newly-known") {
      return `${label}: left ${filter} because a size estimate became available (${formatTokenValue(entry.currentTokens)}; was Size not known).`;
    }
    return `${label}: left ${filter} because its size stopped being reported (was ${formatTokenValue(entry.previousTokens)}).`;
  }
  if (entry.reason === "newly-known") {
    return `${label}: entered ${filter} because a size estimate became available (${formatTokenValue(entry.currentTokens)}; was Size not known).`;
  }
  return `${label}: entered ${filter} because its size stopped being reported (was ${formatTokenValue(entry.previousTokens)}).`;
}

function formatInventoryLine(
  entry: SizeFilterInventoryEntry,
  size: OtherItemsBrowseSize,
): string {
  const filter = sizeFilterLabel(size);
  const sizes = entry.tokens.map(formatTokenValue).join(", ");
  const countText =
    entry.matchingCount === entry.totalCount
      ? formatItemCount(entry.matchingCount)
      : `${entry.matchingCount} of ${entry.totalCount} matching`;
  if (entry.direction === "removed") {
    return `${entry.kind} ${entry.name}: removed from inventory, no longer in ${filter} (${countText}; ${sizes}).`;
  }
  return `${entry.kind} ${entry.name}: added to inventory in ${filter} (${countText}; ${sizes}).`;
}

function formatAmbiguousLine(
  entry: SizeFilterAmbiguousGroup,
  size: OtherItemsBrowseSize,
): string {
  const filter = sizeFilterLabel(size);
  const countNote = entry.inventoryCountChanged
    ? `${entry.previousTotalCount} total before, ${entry.currentTotalCount} total now`
    : `${entry.previousTotalCount} total before and now`;
  return `${entry.kind} ${entry.name}: ambiguous repeated label (${entry.previousMatchingCount} in ${filter} before, ${entry.currentMatchingCount} in ${filter} now; ${countNote}); kept grouped without guessing individual matches.`;
}

function buildInventoryEntry(
  entry: UnmatchedItemEntry,
  direction: "added" | "removed",
  size: OtherItemsBrowseSize,
): SizeFilterInventoryEntry | null {
  const matchingCount = countMatchingTokens(entry.tokens, size);
  if (matchingCount === 0) return null;
  return {
    kind: entry.kind,
    name: entry.name,
    direction,
    matchingCount,
    totalCount: entry.tokens.length,
    tokens: entry.tokens,
  };
}

function buildAmbiguousGroup(
  entry: AmbiguousLabelEntry,
  size: OtherItemsBrowseSize,
): SizeFilterAmbiguousGroup | null {
  const previousMatchingCount = countMatchingTokens(entry.previousTokens, size);
  const currentMatchingCount = countMatchingTokens(entry.currentTokens, size);
  if (previousMatchingCount === 0 && currentMatchingCount === 0) {
    return null;
  }
  return {
    kind: entry.kind,
    name: entry.name,
    previousMatchingCount,
    currentMatchingCount,
    previousTotalCount: entry.previousCount,
    currentTotalCount: entry.currentCount,
    previousTokens: entry.previousTokens,
    currentTokens: entry.currentTokens,
    inventoryCountChanged: entry.previousCount !== entry.currentCount,
  };
}

function buildAnnouncement(
  kind: OtherItemsBrowseKind,
  size: OtherItemsBrowseSize,
  counts: SizeFilterTransitionCounts,
): string {
  const filter = formatFilterLabel(kind, size);
  const base = `${filter}: ${counts.previousMatching} to ${counts.currentMatching} ${counts.currentMatching === 1 ? "item" : "items"}`;
  const parts: string[] = [];

  if (counts.movedOut > 0) {
    parts.push(
      `${formatItemCount(counts.movedOut)} left due to size reporting changes`,
    );
  }
  if (counts.movedIn > 0) {
    parts.push(
      `${formatItemCount(counts.movedIn)} entered due to size reporting changes`,
    );
  }
  if (counts.inventoryRemoved > 0) {
    parts.push(`${formatItemCount(counts.inventoryRemoved)} removed`);
  }
  if (counts.inventoryAdded > 0) {
    parts.push(`${formatItemCount(counts.inventoryAdded)} added`);
  }
  if (counts.ambiguousGroups > 0) {
    parts.push(
      `${counts.ambiguousGroups} ambiguous repeated label ${counts.ambiguousGroups === 1 ? "group" : "groups"} kept grouped`,
    );
  }

  if (parts.length === 0) {
    return `${base}. No filter transitions.`;
  }
  return `${base} (${parts.join("; ")}).`;
}

/**
 * Compares two supplied snapshots of items outside Tool Belts under the
 * active kind and size filters, distinguishing items that moved between size
 * filters from inventory additions/removals while keeping repeated labels
 * grouped without guessing individual matches.
 */
export function compareOtherSizeFilterTransitions(
  previous: OtherSizeFilterSnapshot,
  current: OtherSizeFilterSnapshot,
  navigation: OtherItemsReportNavigation = {},
): OtherSizeFilterTransitions {
  const kind: OtherItemsBrowseKind = navigation.kind ?? "any";
  const size: OtherItemsBrowseSize = navigation.size ?? "any";

  const previousUnloaded = filterOtherItems(previous.report, previous.snapshot);
  const currentUnloaded = filterOtherItems(current.report, current.snapshot);

  const previousByKind = filterReportByKind(previousUnloaded, kind);
  const currentByKind = filterReportByKind(currentUnloaded, kind);

  const comparison = compareOtherItemSizeCorrections(
    previousByKind,
    currentByKind,
  );

  if (
    comparison.status === "both-unsupported" ||
    comparison.status === "became-supported" ||
    comparison.status === "became-unsupported"
  ) {
    const filter = formatFilterLabel(kind, size);
    let announcement: string;
    if (comparison.status === "both-unsupported") {
      announcement = `${filter}: reporting is unsupported in both snapshots.`;
    } else if (comparison.status === "became-supported") {
      const currentMatching = countMatchingItems(currentByKind, size);
      announcement = `${filter}: reporting is now supported (${formatItemCount(currentMatching)} matching).`;
    } else {
      const previousMatching = countMatchingItems(previousByKind, size);
      announcement = `${filter}: reporting stopped (${formatItemCount(previousMatching)} previously matched).`;
    }

    return {
      status: comparison.status,
      kind,
      size,
      comparison,
      movedOut: [],
      movedIn: [],
      inventoryRemoved: [],
      inventoryAdded: [],
      ambiguous: [],
      counts: null,
      announcement,
    };
  }

  const movedOut: SizeFilterMoveEntry[] = [];
  const movedIn: SizeFilterMoveEntry[] = [];

  for (const entry of comparison.corrections) {
    if (entry.change === "changed-estimate") continue;
    if (size === "unknown") {
      if (entry.change === "newly-known") {
        movedOut.push({
          kind: entry.kind,
          name: entry.name,
          reason: "newly-known",
          direction: "left",
          previousTokens: entry.previousTokens,
          currentTokens: entry.currentTokens,
        });
      } else {
        movedIn.push({
          kind: entry.kind,
          name: entry.name,
          reason: "no-longer-reported",
          direction: "entered",
          previousTokens: entry.previousTokens,
          currentTokens: entry.currentTokens,
        });
      }
    } else if (size === "known") {
      if (entry.change === "no-longer-reported") {
        movedOut.push({
          kind: entry.kind,
          name: entry.name,
          reason: "no-longer-reported",
          direction: "left",
          previousTokens: entry.previousTokens,
          currentTokens: entry.currentTokens,
        });
      } else {
        movedIn.push({
          kind: entry.kind,
          name: entry.name,
          reason: "newly-known",
          direction: "entered",
          previousTokens: entry.previousTokens,
          currentTokens: entry.currentTokens,
        });
      }
    }
  }

  const inventoryRemoved: SizeFilterInventoryEntry[] = [];
  for (const entry of comparison.removed) {
    const built = buildInventoryEntry(entry, "removed", size);
    if (built !== null) inventoryRemoved.push(built);
  }

  const inventoryAdded: SizeFilterInventoryEntry[] = [];
  for (const entry of comparison.added) {
    const built = buildInventoryEntry(entry, "added", size);
    if (built !== null) inventoryAdded.push(built);
  }

  const ambiguous: SizeFilterAmbiguousGroup[] = [];
  for (const entry of comparison.ambiguous) {
    const built = buildAmbiguousGroup(entry, size);
    if (built !== null) ambiguous.push(built);
  }

  let inventoryRemovedCount = 0;
  for (const entry of inventoryRemoved) {
    inventoryRemovedCount += entry.matchingCount;
  }
  let inventoryAddedCount = 0;
  for (const entry of inventoryAdded) {
    inventoryAddedCount += entry.matchingCount;
  }

  const counts: SizeFilterTransitionCounts = {
    previousMatching: countMatchingItems(previousByKind, size),
    currentMatching: countMatchingItems(currentByKind, size),
    movedOut: movedOut.length,
    movedIn: movedIn.length,
    inventoryRemoved: inventoryRemovedCount,
    inventoryAdded: inventoryAddedCount,
    ambiguousGroups: ambiguous.length,
  };

  const hasMoves = movedOut.length > 0 || movedIn.length > 0;
  const hasInventoryChanges =
    inventoryRemoved.length > 0 ||
    inventoryAdded.length > 0 ||
    ambiguous.some((group) => group.inventoryCountChanged);
  const hasAmbiguous = ambiguous.length > 0;

  let status: Exclude<
    OtherSizeFilterTransitions["status"],
    "both-unsupported" | "became-supported" | "became-unsupported"
  >;
  if (
    counts.previousMatching === 0 &&
    counts.currentMatching === 0 &&
    !hasMoves &&
    !hasInventoryChanges &&
    !hasAmbiguous
  ) {
    status = "empty";
  } else if (hasMoves && hasInventoryChanges) {
    status = "mixed";
  } else if (hasInventoryChanges) {
    status = "inventory-changed";
  } else if (hasMoves) {
    status = "moved";
  } else if (hasAmbiguous) {
    status = "ambiguous";
  } else {
    status = "unchanged";
  }

  return {
    status,
    kind,
    size,
    comparison,
    movedOut,
    movedIn,
    inventoryRemoved,
    inventoryAdded,
    ambiguous,
    counts,
    announcement: buildAnnouncement(kind, size, counts),
  };
}

/**
 * Renders a read-only section explaining why items left or entered the active
 * kind and size filter between two supplied snapshots.
 */
export function otherSizeFilterTransitionsSection(
  transitions: OtherSizeFilterTransitions,
): ViewElement {
  const filter = formatFilterLabel(transitions.kind, transitions.size);
  const children: ViewElement[] = [el("h2", {}, SECTION_HEADING)];

  if (transitions.status === "both-unsupported") {
    const comp = transitions.comparison;
    if (comp.status === "both-unsupported") {
      children.push(
        el(
          "p",
          {},
          `Cannot explain changes for ${filter}: neither snapshot supports reporting (previous: ${comp.previousReason}; current: ${comp.currentReason}).`,
        ),
      );
    }
    children.push(el("p", {}, READ_ONLY_NOTE));
    return el("section", {}, ...children);
  }

  if (transitions.status === "became-supported") {
    const comp = transitions.comparison;
    if (comp.status === "became-supported") {
      children.push(
        el(
          "p",
          {},
          `Reporting is now supported for ${filter} after a gap (${comp.previousReason}). Earlier entries are unavailable, so filter movement cannot be computed.`,
        ),
      );
    }
    children.push(el("p", {}, READ_ONLY_NOTE));
    return el("section", {}, ...children);
  }

  if (transitions.status === "became-unsupported") {
    const comp = transitions.comparison;
    if (comp.status === "became-unsupported") {
      children.push(
        el(
          "p",
          {},
          `Reporting stopped for ${filter} (${comp.currentReason}). Current entries are unavailable, so disappearance from the list is due to lost reporting, not a confirmed removal.`,
        ),
      );
    }
    children.push(el("p", {}, READ_ONLY_NOTE));
    return el("section", {}, ...children);
  }

  const counts = transitions.counts;
  if (counts === null) {
    children.push(el("p", {}, READ_ONLY_NOTE));
    return el("section", {}, ...children);
  }
  children.push(
    el(
      "p",
      {},
      `Active filter (${filter}): ${counts.previousMatching} to ${counts.currentMatching} ${counts.currentMatching === 1 ? "item" : "items"}.`,
    ),
  );

  if (transitions.movedOut.length > 0 || transitions.movedIn.length > 0) {
    children.push(
      el(
        "p",
        {},
        `Moved between size filters (not an inventory change): ${counts.movedOut} left, ${counts.movedIn} entered.`,
      ),
    );
    children.push(
      el(
        "ul",
        {},
        ...transitions.movedOut.map((entry) =>
          el("li", {}, formatMoveLine(entry, transitions.size)),
        ),
        ...transitions.movedIn.map((entry) =>
          el("li", {}, formatMoveLine(entry, transitions.size)),
        ),
      ),
    );
  }

  if (
    transitions.inventoryRemoved.length > 0 ||
    transitions.inventoryAdded.length > 0
  ) {
    children.push(
      el(
        "p",
        {},
        `Actual inventory changes in this filter: ${counts.inventoryRemoved} removed, ${counts.inventoryAdded} added.`,
      ),
    );
    children.push(
      el(
        "ul",
        {},
        ...transitions.inventoryRemoved.map((entry) =>
          el("li", {}, formatInventoryLine(entry, transitions.size)),
        ),
        ...transitions.inventoryAdded.map((entry) =>
          el("li", {}, formatInventoryLine(entry, transitions.size)),
        ),
      ),
    );
  }

  if (transitions.ambiguous.length > 0) {
    children.push(
      el(
        "p",
        {},
        `Ambiguous repeated labels kept grouped (${counts.ambiguousGroups}):`,
      ),
    );
    children.push(
      el(
        "ul",
        {},
        ...transitions.ambiguous.map((entry) =>
          el("li", {}, formatAmbiguousLine(entry, transitions.size)),
        ),
      ),
    );
  }

  if (transitions.status === "empty") {
    children.push(
      el("p", {}, `No items matched ${filter} in either snapshot.`),
    );
  } else if (transitions.status === "unchanged") {
    children.push(
      el(
        "p",
        {},
        transitions.size === "any" &&
          transitions.comparison.corrections.length > 0
          ? `No items left or entered ${filter}; ${transitions.comparison.corrections.length} size ${transitions.comparison.corrections.length === 1 ? "correction occurred" : "corrections occurred"} within the list.`
          : `No items left or entered ${filter} between snapshots.`,
      ),
    );
  }

  children.push(el("p", {}, READ_ONLY_NOTE));
  return el("section", {}, ...children);
}

/**
 * Composes `otherItemsReportNavigationView` with size-filter transition
 * explanations derived from `compareOtherItemSizeCorrections`.
 */
export function otherItemsReportNavigationWithSizeTransitionsView(
  previous: OtherSizeFilterSnapshot,
  current: OtherSizeFilterSnapshot,
  navigation: OtherItemsReportNavigation = {},
): { body: readonly ViewElement[]; announcement: string } {
  const base = otherItemsReportNavigationView(
    current.report,
    current.snapshot,
    navigation,
  );
  const transitions = compareOtherSizeFilterTransitions(
    previous,
    current,
    navigation,
  );
  return {
    body: [...base.body, otherSizeFilterTransitionsSection(transitions)],
    announcement: transitions.announcement,
  };
}

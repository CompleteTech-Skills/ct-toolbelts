import { actionForm, el, type ViewElement } from "./picker-view.ts";
import type { OtherItem, OtherItemsReport } from "./other-items.ts";

export type OtherItemSizeRank = OtherItem & {
  /** One-based position in the original report, retained to identify repeats. */
  position: number;
  /** Competition rank among reported known sizes; equal sizes share a rank. */
  knownRank: number;
  /** Inclusive ranks possible after the missing sizes are supplied. */
  possibleRankRange: readonly [first: number, last: number];
};

export type OtherItemsSizeRankRange =
  | { supported: false; reason: string }
  | {
      supported: true;
      unknownCount: number;
      knownItems: readonly OtherItemSizeRank[];
      unknownItems: readonly (OtherItem & { position: number })[];
    };

function assertValidTokens(tokens: number | null): void {
  if (tokens === null) return;
  if (typeof tokens !== "number" || !Number.isFinite(tokens) || tokens < 0) {
    throw new RangeError(
      "Item token size must be a finite non-negative number or null",
    );
  }
}

/** Ranks every known report entry without merging repeated names or kinds. */
export function rankOtherItemSizes(
  report: OtherItemsReport,
): OtherItemsSizeRankRange {
  if (!report.supported) return { supported: false, reason: report.reason };

  const known: Array<OtherItem & { position: number }> = [];
  const unknownItems: Array<OtherItem & { position: number }> = [];
  report.items.forEach((item, index) => {
    assertValidTokens(item.tokens);
    const positioned = { ...item, position: index + 1 };
    if (item.tokens === null) unknownItems.push(positioned);
    else known.push(positioned);
  });

  known.sort((a, b) => {
    if (a.tokens === null || b.tokens === null) return 0;
    return b.tokens - a.tokens || a.position - b.position;
  });

  let previousTokens: number | undefined;
  let currentRank = 0;
  const knownItems = known.map((item, index): OtherItemSizeRank => {
    if (item.tokens !== previousTokens) currentRank = index + 1;
    previousTokens = item.tokens as number;
    return {
      ...item,
      tokens: item.tokens as number,
      knownRank: currentRank,
      possibleRankRange: [currentRank, currentRank + unknownItems.length],
    };
  });

  return {
    supported: true,
    unknownCount: unknownItems.length,
    knownItems,
    unknownItems,
  };
}

function rankLabel(rank: number): string {
  const mod100 = rank % 100;
  const suffix =
    mod100 >= 11 && mod100 <= 13
      ? "th"
      : rank % 10 === 1
        ? "st"
        : rank % 10 === 2
          ? "nd"
          : rank % 10 === 3
            ? "rd"
            : "th";
  return `${rank}${suffix}`;
}

function rangeLabel([first, last]: readonly [number, number]): string {
  return first === last
    ? rankLabel(first)
    : `${rankLabel(first)}–${rankLabel(last)}`;
}

/** A separate explanatory section; it contains no controls and does not score rows. */
export function otherItemsSizeRankRangeSection(
  report: OtherItemsReport,
): ViewElement {
  const result = rankOtherItemSizes(report);
  if (!result.supported) {
    return el(
      "section",
      {},
      el("h2", {}, "Size rank among items outside Tool Belts"),
      el(
        "p",
        {},
        `Ranks unavailable because this agent does not report external items: ${result.reason}`,
      ),
    );
  }

  const children: ViewElement[] = [
    el("h2", {}, "Size rank among items outside Tool Belts"),
    el(
      "p",
      {},
      result.unknownCount === 0
        ? "Ranks use all reported sizes. These items do not change the load score and cannot be unloaded by Tool Belts."
        : `Ranks use known sizes only. Each known item's possible rank range allows for ${result.unknownCount} item${result.unknownCount === 1 ? "" : "s"} with missing size; these items do not change the load score and cannot be unloaded by Tool Belts.`,
    ),
  ];

  if (result.knownItems.length > 0) {
    const knownItems = result.knownItems;
    const knownListItems = knownItems.map((item, index) => {
      // knownItems is sorted descending by size, so equal sizes are adjacent.
      const tied =
        (index > 0 && knownItems[index - 1]?.tokens === item.tokens) ||
        (index + 1 < knownItems.length &&
          knownItems[index + 1]?.tokens === item.tokens);
      const tieNote = tied ? " (tied)" : "";
      return el(
        "li",
        {},
        `${item.kind} ${item.name} [report position ${item.position}]: about ${item.tokens} tokens; rank ${rankLabel(item.knownRank)}${tieNote} among known sizes; possible rank ${rangeLabel(item.possibleRankRange)} with missing sizes supplied.`,
      );
    });
    children.push({ tag: "ul", attrs: {}, children: knownListItems });
  }
  if (result.unknownItems.length > 0) {
    const unknownListItems = result.unknownItems.map((item) =>
      el(
        "li",
        {},
        `${item.kind} ${item.name} [report position ${item.position}]: size not known.`,
      ),
    );
    children.push(el("p", {}, "Items with missing size:"), {
      tag: "ul",
      attrs: {},
      children: unknownListItems,
    });
  }
  if (result.knownItems.length === 0 && result.unknownItems.length === 0) {
    children.push(el("p", {}, "No external items are reported."));
  }
  return el("section", {}, ...children);
}

export const OTHER_ITEMS_SIZE_RANK_PAGE_ACTION = "page-other-items-size-rank";
export const DEFAULT_OTHER_ITEMS_SIZE_RANK_PAGE_SIZE = 10;

export type OtherItemsSizeRankRangePageOptions = {
  /** Zero-based requested page index; clamped to the valid range for the current report. */
  page?: number;
  /** Maximum number of entries shown on one page. Must be a positive safe integer. */
  pageSize?: number;
};

export type OtherItemSizeRankPageEntry =
  | { group: "known"; item: OtherItemSizeRank; tied: boolean }
  | { group: "unknown"; item: OtherItem & { position: number } };

export type OtherItemsSizeRankRangePage =
  | {
      supported: false;
      reason: string;
      announcement: string;
    }
  | {
      supported: true;
      page: number;
      pageSize: number;
      totalPages: number;
      totalItems: number;
      rangeStart: number;
      rangeEnd: number;
      hasPrevious: boolean;
      hasNext: boolean;
      knownCount: number;
      unknownCount: number;
      knownItems: readonly OtherItemSizeRank[];
      unknownItems: readonly (OtherItem & { position: number })[];
      tiedTokens: ReadonlySet<number>;
      entries: readonly OtherItemSizeRankPageEntry[];
      announcement: string;
    };

function assertValidPageSize(pageSize: number): number {
  if (!Number.isSafeInteger(pageSize) || pageSize < 1) {
    throw new RangeError("Page size must be a positive safe integer");
  }
  return pageSize;
}

function normalizePage(page: number | undefined, totalPages: number): number {
  if (page === undefined || !Number.isFinite(page)) return 0;
  const floored = Math.floor(page);
  if (floored < 0) return 0;
  if (floored >= totalPages) return totalPages - 1;
  return floored;
}

function findTiedTokens(knownItems: readonly OtherItemSizeRank[]): Set<number> {
  const counts = new Map<number, number>();
  for (const item of knownItems) {
    counts.set(
      item.tokens as number,
      (counts.get(item.tokens as number) ?? 0) + 1,
    );
  }
  const tied = new Set<number>();
  for (const [tokens, count] of counts) {
    if (count > 1) tied.add(tokens);
  }
  return tied;
}

function buildRangeAnnouncement(
  rangeStart: number,
  rangeEnd: number,
  totalItems: number,
  page: number,
  totalPages: number,
  knownCount: number,
  unknownCount: number,
): string {
  if (totalItems === 0) {
    return "Showing 0 of 0 external items; no external items are reported.";
  }
  const prefix = `Showing items ${rangeStart}–${rangeEnd} of ${totalItems} (page ${page + 1} of ${totalPages}).`;
  if (unknownCount === 0) {
    return `${prefix} Ranks use all reported known sizes.`;
  }
  if (knownCount === 0) {
    return `${prefix} All ${unknownCount} ${unknownCount === 1 ? "item has" : "items have"} missing size.`;
  }
  return `${prefix} ${knownCount} with known size, ${unknownCount} with missing size.`;
}

/**
 * Ranks every known report entry using the full unknown count before slicing
 * into a bounded page. Missing sizes stay separate after all known items.
 */
export function paginateOtherItemSizeRanks(
  report: OtherItemsReport,
  options: OtherItemsSizeRankRangePageOptions = {},
): OtherItemsSizeRankRangePage {
  const pageSize = assertValidPageSize(
    options.pageSize ?? DEFAULT_OTHER_ITEMS_SIZE_RANK_PAGE_SIZE,
  );
  const result = rankOtherItemSizes(report);
  if (!result.supported) {
    return {
      supported: false,
      reason: result.reason,
      announcement: `Ranks unavailable because this agent does not report external items: ${result.reason}`,
    };
  }

  const tiedTokens = findTiedTokens(result.knownItems);
  const allEntries: OtherItemSizeRankPageEntry[] = [
    ...result.knownItems.map((item): OtherItemSizeRankPageEntry => ({
      group: "known",
      item,
      tied: tiedTokens.has(item.tokens as number),
    })),
    ...result.unknownItems.map((item): OtherItemSizeRankPageEntry => ({
      group: "unknown",
      item,
    })),
  ];

  const totalItems = allEntries.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const page = normalizePage(options.page, totalPages);
  const startIndex = page * pageSize;
  const entries = allEntries.slice(startIndex, startIndex + pageSize);
  const rangeStart = totalItems === 0 ? 0 : startIndex + 1;
  const rangeEnd = totalItems === 0 ? 0 : startIndex + entries.length;

  const knownItems: OtherItemSizeRank[] = [];
  const unknownItems: Array<OtherItem & { position: number }> = [];
  for (const entry of entries) {
    if (entry.group === "known") knownItems.push(entry.item);
    else unknownItems.push(entry.item);
  }

  const announcement = buildRangeAnnouncement(
    rangeStart,
    rangeEnd,
    totalItems,
    page,
    totalPages,
    result.knownItems.length,
    result.unknownCount,
  );

  return {
    supported: true,
    page,
    pageSize,
    totalPages,
    totalItems,
    rangeStart,
    rangeEnd,
    hasPrevious: page > 0,
    hasNext: page < totalPages - 1,
    knownCount: result.knownItems.length,
    unknownCount: result.unknownCount,
    knownItems,
    unknownItems,
    tiedTokens,
    entries,
    announcement,
  };
}

/**
 * A bounded, paged variant of the external size ranking section with previous
 * and next controls and a range announcement. Rows have no unload controls and
 * do not change the load score.
 */
export function otherItemsSizeRankRangePageSection(
  report: OtherItemsReport,
  options: OtherItemsSizeRankRangePageOptions = {},
): ViewElement {
  const pageResult = paginateOtherItemSizeRanks(report, options);
  if (!pageResult.supported) {
    return el(
      "section",
      {},
      el("h2", {}, "Size rank among items outside Tool Belts"),
      el(
        "p",
        { role: "status", "aria-live": "polite" },
        pageResult.announcement,
      ),
    );
  }

  const children: ViewElement[] = [
    el("h2", {}, "Size rank among items outside Tool Belts"),
    el(
      "p",
      {},
      pageResult.unknownCount === 0
        ? "Ranks use all reported sizes. These items do not change the load score and cannot be unloaded by Tool Belts."
        : `Ranks use known sizes only. Each known item's possible rank range allows for ${pageResult.unknownCount} item${pageResult.unknownCount === 1 ? "" : "s"} with missing size; these items do not change the load score and cannot be unloaded by Tool Belts.`,
    ),
    el("p", { role: "status", "aria-live": "polite" }, pageResult.announcement),
  ];

  if (pageResult.knownItems.length > 0) {
    children.push(
      el(
        "ul",
        {},
        ...pageResult.knownItems.map((item) => {
          const tieNote = pageResult.tiedTokens.has(item.tokens as number)
            ? " (tied)"
            : "";
          return el(
            "li",
            {},
            `${item.kind} ${item.name} [report position ${item.position}]: about ${item.tokens} tokens; rank ${rankLabel(item.knownRank)}${tieNote} among known sizes; possible rank ${rangeLabel(item.possibleRankRange)} with missing sizes supplied.`,
          );
        }),
      ),
    );
  }
  if (pageResult.unknownItems.length > 0) {
    children.push(
      el("p", {}, "Items with missing size:"),
      el(
        "ul",
        {},
        ...pageResult.unknownItems.map((item) =>
          el(
            "li",
            {},
            `${item.kind} ${item.name} [report position ${item.position}]: size not known.`,
          ),
        ),
      ),
    );
  }
  if (pageResult.totalItems === 0) {
    children.push(el("p", {}, "No external items are reported."));
  }

  const controls: ViewElement[] = [];
  if (pageResult.hasPrevious) {
    controls.push(
      actionForm(
        OTHER_ITEMS_SIZE_RANK_PAGE_ACTION,
        {
          page: String(pageResult.page - 1),
          pageSize: String(pageResult.pageSize),
        },
        el("button", { type: "submit" }, "Previous page"),
      ),
    );
  }
  if (pageResult.hasNext) {
    controls.push(
      actionForm(
        OTHER_ITEMS_SIZE_RANK_PAGE_ACTION,
        {
          page: String(pageResult.page + 1),
          pageSize: String(pageResult.pageSize),
        },
        el("button", { type: "submit" }, "Next page"),
      ),
    );
  }
  if (controls.length > 0) {
    children.push(el("div", {}, ...controls));
  }

  return el("section", {}, ...children);
}

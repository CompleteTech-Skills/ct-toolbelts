import { el, type ViewElement } from "./picker-view.ts";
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

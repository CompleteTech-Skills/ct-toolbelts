import type { OtherItem, OtherItemsReport } from "./other-items.ts";
import { el, type PickerView, type ViewElement } from "./picker-view.ts";

export type SizeCorrectionKind =
  "newly-known" | "no-longer-reported" | "changed-estimate";

export type SizeCorrectionEntry = {
  readonly kind: "skill" | "tool";
  readonly name: string;
  readonly change: SizeCorrectionKind;
  readonly previousTokens: number | null;
  readonly currentTokens: number | null;
  readonly deltaTokens: number | null;
};

export type AmbiguousLabelEntry = {
  readonly kind: "skill" | "tool";
  readonly name: string;
  readonly previousCount: number;
  readonly currentCount: number;
  readonly previousTokens: readonly (number | null)[];
  readonly currentTokens: readonly (number | null)[];
};

export type UnmatchedItemEntry = {
  readonly kind: "skill" | "tool";
  readonly name: string;
  readonly tokens: readonly (number | null)[];
};

export type SizeTotalsSummary = {
  readonly previousCount: number;
  readonly currentCount: number;
  readonly previousKnownTokens: number;
  readonly currentKnownTokens: number;
  readonly knownTokenDelta: number;
  readonly previousUnknownSizes: number;
  readonly currentUnknownSizes: number;
  readonly unknownSizeDelta: number;
};

export type SizeCorrectionStatus =
  | "both-unsupported"
  | "became-supported"
  | "became-unsupported"
  | "empty"
  | "inventory-changed"
  | "corrected"
  | "ambiguous"
  | "unchanged";

export type OtherItemSizeCorrections =
  | {
      readonly status: "both-unsupported";
      readonly previousReason: string;
      readonly currentReason: string;
      readonly inventoryUnchanged: false;
      readonly hasChanges: false;
      readonly corrections: readonly [];
      readonly unchangedCount: 0;
      readonly added: readonly [];
      readonly removed: readonly [];
      readonly ambiguous: readonly [];
      readonly totals: null;
    }
  | {
      readonly status: "became-supported";
      readonly previousReason: string;
      readonly currentCount: number;
      readonly currentKnownTokens: number;
      readonly currentUnknownSizes: number;
      readonly inventoryUnchanged: false;
      readonly hasChanges: false;
      readonly corrections: readonly [];
      readonly unchangedCount: 0;
      readonly added: readonly [];
      readonly removed: readonly [];
      readonly ambiguous: readonly [];
      readonly totals: null;
    }
  | {
      readonly status: "became-unsupported";
      readonly currentReason: string;
      readonly previousCount: number;
      readonly previousKnownTokens: number;
      readonly previousUnknownSizes: number;
      readonly inventoryUnchanged: false;
      readonly hasChanges: false;
      readonly corrections: readonly [];
      readonly unchangedCount: 0;
      readonly added: readonly [];
      readonly removed: readonly [];
      readonly ambiguous: readonly [];
      readonly totals: null;
    }
  | {
      readonly status:
        "empty" | "inventory-changed" | "corrected" | "ambiguous" | "unchanged";
      readonly inventoryUnchanged: boolean;
      readonly hasChanges: boolean;
      readonly corrections: readonly SizeCorrectionEntry[];
      readonly unchangedCount: number;
      readonly added: readonly UnmatchedItemEntry[];
      readonly removed: readonly UnmatchedItemEntry[];
      readonly ambiguous: readonly AmbiguousLabelEntry[];
      readonly totals: SizeTotalsSummary;
    };

const SECTION_HEADING = "Size corrections for items not loaded by Tool Belts";
const READ_ONLY_NOTE =
  "These comparisons are read-only. They do not change the load score, and Tool Belts cannot unload these items.";

function assertValidTokens(tokens: number | null): void {
  if (tokens === null) return;
  if (typeof tokens !== "number" || !Number.isFinite(tokens) || tokens < 0) {
    throw new RangeError(
      "Item token size must be a finite non-negative number or null",
    );
  }
}

function compareByKindAndName(
  a: { readonly kind: "skill" | "tool"; readonly name: string },
  b: { readonly kind: "skill" | "tool"; readonly name: string },
): number {
  if (a.kind < b.kind) return -1;
  if (a.kind > b.kind) return 1;
  if (a.name < b.name) return -1;
  if (a.name > b.name) return 1;
  return 0;
}

function sortTokenValues(
  values: readonly (number | null)[],
): (number | null)[] {
  return [...values].sort((a, b) => {
    if (a === null && b === null) return 0;
    if (a === null) return 1;
    if (b === null) return -1;
    return a - b;
  });
}

function countReportTotals(items: readonly OtherItem[]): {
  count: number;
  knownTokens: number;
  unknownSizes: number;
} {
  let knownTokens = 0;
  let unknownSizes = 0;
  for (const item of items) {
    assertValidTokens(item.tokens);
    if (item.tokens === null) unknownSizes += 1;
    else knownTokens += item.tokens;
  }
  return { count: items.length, knownTokens, unknownSizes };
}

function groupByKindAndName(
  items: readonly OtherItem[],
): Map<"skill" | "tool", Map<string, OtherItem[]>> {
  const grouped = new Map<"skill" | "tool", Map<string, OtherItem[]>>([
    ["skill", new Map<string, OtherItem[]>()],
    ["tool", new Map<string, OtherItem[]>()],
  ]);

  for (const item of items) {
    const byName = grouped.get(item.kind)!;
    const existing = byName.get(item.name);
    if (existing !== undefined) {
      existing.push(item);
    } else {
      byName.set(item.name, [item]);
    }
  }

  return grouped;
}

function formatTokenValue(tokens: number | null): string {
  return tokens === null
    ? "Size not known"
    : `about ${tokens} tokens (estimate)`;
}

function formatSignedDelta(delta: number): string {
  return delta > 0 ? `+${delta}` : `${delta}`;
}

function formatCorrectionLine(entry: SizeCorrectionEntry): string {
  const label = `${entry.kind} ${entry.name}`;
  switch (entry.change) {
    case "newly-known":
      return `${label}: size now known — ${formatTokenValue(entry.currentTokens)} (was Size not known)`;
    case "no-longer-reported":
      return `${label}: size no longer reported (was ${formatTokenValue(entry.previousTokens)})`;
    case "changed-estimate": {
      const delta = entry.deltaTokens ?? 0;
      return `${label}: about ${entry.previousTokens} tokens to about ${entry.currentTokens} tokens (${formatSignedDelta(delta)} tokens, estimate)`;
    }
  }
}

function formatAmbiguousLine(entry: AmbiguousLabelEntry): string {
  const before =
    entry.previousCount === 1 ? "1 entry" : `${entry.previousCount} entries`;
  const after =
    entry.currentCount === 1 ? "1 entry" : `${entry.currentCount} entries`;
  return `${entry.kind} ${entry.name}: ambiguous repeated label (${before} before, ${after} now); not matched automatically`;
}

function formatUnmatchedLine(
  entry: UnmatchedItemEntry,
  direction: "added" | "removed",
): string {
  const count =
    entry.tokens.length === 1 ? "1 entry" : `${entry.tokens.length} entries`;
  const sizes = entry.tokens.map(formatTokenValue).join(", ");
  const verb =
    direction === "added"
      ? "only in current report"
      : "only in previous report";
  return `${entry.kind} ${entry.name} (${verb}, ${count}): ${sizes}`;
}

/**
 * Compares two already-filtered reports of items outside Tool Belts.
 * Does not mutate inputs, does not guess pairings for repeated ambiguous labels,
 * and keeps unsupported reports distinct from empty inventories.
 */
export function compareOtherItemSizeCorrections(
  previous: OtherItemsReport,
  current: OtherItemsReport,
): OtherItemSizeCorrections {
  if (!previous.supported) {
    if (!current.supported) {
      return {
        status: "both-unsupported",
        previousReason: previous.reason,
        currentReason: current.reason,
        inventoryUnchanged: false,
        hasChanges: false,
        corrections: [],
        unchangedCount: 0,
        added: [],
        removed: [],
        ambiguous: [],
        totals: null,
      };
    }

    const after = countReportTotals(current.items);
    return {
      status: "became-supported",
      previousReason: previous.reason,
      currentCount: after.count,
      currentKnownTokens: after.knownTokens,
      currentUnknownSizes: after.unknownSizes,
      inventoryUnchanged: false,
      hasChanges: false,
      corrections: [],
      unchangedCount: 0,
      added: [],
      removed: [],
      ambiguous: [],
      totals: null,
    };
  }

  if (!current.supported) {
    const before = countReportTotals(previous.items);
    return {
      status: "became-unsupported",
      currentReason: current.reason,
      previousCount: before.count,
      previousKnownTokens: before.knownTokens,
      previousUnknownSizes: before.unknownSizes,
      inventoryUnchanged: false,
      hasChanges: false,
      corrections: [],
      unchangedCount: 0,
      added: [],
      removed: [],
      ambiguous: [],
      totals: null,
    };
  }

  const before = countReportTotals(previous.items);
  const after = countReportTotals(current.items);
  const totals: SizeTotalsSummary = {
    previousCount: before.count,
    currentCount: after.count,
    previousKnownTokens: before.knownTokens,
    currentKnownTokens: after.knownTokens,
    knownTokenDelta: after.knownTokens - before.knownTokens,
    previousUnknownSizes: before.unknownSizes,
    currentUnknownSizes: after.unknownSizes,
    unknownSizeDelta: after.unknownSizes - before.unknownSizes,
  };

  if (before.count === 0 && after.count === 0) {
    return {
      status: "empty",
      inventoryUnchanged: true,
      hasChanges: false,
      corrections: [],
      unchangedCount: 0,
      added: [],
      removed: [],
      ambiguous: [],
      totals,
    };
  }

  const prevGrouped = groupByKindAndName(previous.items);
  const currGrouped = groupByKindAndName(current.items);

  const corrections: SizeCorrectionEntry[] = [];
  const added: UnmatchedItemEntry[] = [];
  const removed: UnmatchedItemEntry[] = [];
  const ambiguous: AmbiguousLabelEntry[] = [];
  let unchangedCount = 0;

  for (const kind of ["skill", "tool"] as const) {
    const prevByName = prevGrouped.get(kind)!;
    const currByName = currGrouped.get(kind)!;
    const names = new Set<string>([...prevByName.keys(), ...currByName.keys()]);

    for (const name of names) {
      const prevEntries = prevByName.get(name) ?? [];
      const currEntries = currByName.get(name) ?? [];

      if (prevEntries.length === 0 && currEntries.length > 0) {
        added.push({
          kind,
          name,
          tokens: sortTokenValues(currEntries.map((item) => item.tokens)),
        });
        continue;
      }

      if (prevEntries.length > 0 && currEntries.length === 0) {
        removed.push({
          kind,
          name,
          tokens: sortTokenValues(prevEntries.map((item) => item.tokens)),
        });
        continue;
      }

      if (prevEntries.length > 1 || currEntries.length > 1) {
        ambiguous.push({
          kind,
          name,
          previousCount: prevEntries.length,
          currentCount: currEntries.length,
          previousTokens: sortTokenValues(
            prevEntries.map((item) => item.tokens),
          ),
          currentTokens: sortTokenValues(
            currEntries.map((item) => item.tokens),
          ),
        });
        continue;
      }

      const prevTokens = prevEntries[0].tokens;
      const currTokens = currEntries[0].tokens;

      if (prevTokens === currTokens) {
        unchangedCount += 1;
      } else if (prevTokens === null && currTokens !== null) {
        corrections.push({
          kind,
          name,
          change: "newly-known",
          previousTokens: null,
          currentTokens: currTokens,
          deltaTokens: null,
        });
      } else if (prevTokens !== null && currTokens === null) {
        corrections.push({
          kind,
          name,
          change: "no-longer-reported",
          previousTokens: prevTokens,
          currentTokens: null,
          deltaTokens: null,
        });
      } else if (prevTokens !== null && currTokens !== null) {
        corrections.push({
          kind,
          name,
          change: "changed-estimate",
          previousTokens: prevTokens,
          currentTokens: currTokens,
          deltaTokens: currTokens - prevTokens,
        });
      }
    }
  }

  corrections.sort(compareByKindAndName);
  added.sort(compareByKindAndName);
  removed.sort(compareByKindAndName);
  ambiguous.sort(compareByKindAndName);

  const inventoryUnchanged =
    added.length === 0 &&
    removed.length === 0 &&
    ambiguous.every((entry) => entry.previousCount === entry.currentCount);
  const hasChanges = corrections.length > 0;

  let status: SizeCorrectionStatus;
  if (!inventoryUnchanged) {
    status = "inventory-changed";
  } else if (corrections.length > 0) {
    status = "corrected";
  } else if (ambiguous.length > 0) {
    status = "ambiguous";
  } else {
    status = "unchanged";
  }

  return {
    status,
    inventoryUnchanged,
    hasChanges,
    corrections,
    unchangedCount,
    added,
    removed,
    ambiguous,
    totals,
  };
}

function formatTotalLine(totals: SizeTotalsSummary): string {
  if (totals.knownTokenDelta === 0) {
    return `Total known estimate is unchanged (about ${totals.currentKnownTokens} tokens).`;
  }
  return `Total known estimate changed from about ${totals.previousKnownTokens} tokens to about ${totals.currentKnownTokens} tokens (${formatSignedDelta(totals.knownTokenDelta)} tokens).`;
}

function formatCorrectionCounts(
  corrections: readonly SizeCorrectionEntry[],
): string {
  let newlyKnown = 0;
  let noLongerReported = 0;
  let changedEstimate = 0;
  for (const entry of corrections) {
    if (entry.change === "newly-known") newlyKnown += 1;
    else if (entry.change === "no-longer-reported") noLongerReported += 1;
    else changedEstimate += 1;
  }

  const parts: string[] = [];
  if (newlyKnown > 0) {
    parts.push(`${newlyKnown} newly known`);
  }
  if (noLongerReported > 0) {
    parts.push(`${noLongerReported} no longer reported`);
  }
  if (changedEstimate > 0) {
    parts.push(
      `${changedEstimate} changed ${changedEstimate === 1 ? "estimate" : "estimates"}`,
    );
  }
  return parts.join(", ");
}

/**
 * Renders a read-only picker section describing size corrections between two
 * already-filtered reports, with no unload controls and no effect on load score.
 */
export function otherItemSizeCorrectionsSection(
  comparison: OtherItemSizeCorrections,
): ViewElement {
  const children: ViewElement[] = [el("h2", {}, SECTION_HEADING)];

  switch (comparison.status) {
    case "both-unsupported":
      children.push(
        el(
          "p",
          {},
          `Cannot compare size corrections: neither report is supported (previous: ${comparison.previousReason}; current: ${comparison.currentReason}).`,
        ),
      );
      break;
    case "became-supported": {
      const countText =
        comparison.currentCount === 0
          ? "none reported"
          : comparison.currentCount === 1
            ? "1 item now reported"
            : `${comparison.currentCount} items now reported`;
      children.push(
        el(
          "p",
          {},
          `Reporting is now supported after a gap (${comparison.previousReason}): ${countText}. Earlier sizes are unavailable, so size corrections cannot be computed.`,
        ),
      );
      break;
    }
    case "became-unsupported": {
      const countText =
        comparison.previousCount === 0
          ? "none were reported previously"
          : comparison.previousCount === 1
            ? "1 item was reported previously"
            : `${comparison.previousCount} items were reported previously`;
      children.push(
        el(
          "p",
          {},
          `Reporting is currently unsupported (${comparison.currentReason}); ${countText}. Size corrections cannot be computed until reporting resumes.`,
        ),
      );
      break;
    }
    case "empty":
      children.push(
        el(
          "p",
          {},
          "No items outside Tool Belts were reported in either report.",
        ),
      );
      break;
    case "unchanged":
      children.push(
        el(
          "p",
          {},
          `No size corrections reported across ${comparison.totals.currentCount} matched ${comparison.totals.currentCount === 1 ? "item" : "items"}.`,
        ),
      );
      children.push(el("p", {}, formatTotalLine(comparison.totals)));
      break;
    case "corrected":
    case "ambiguous":
    case "inventory-changed": {
      if (comparison.status === "inventory-changed") {
        children.push(
          el(
            "p",
            {},
            "The inventory changed between reports, so only matched unambiguous items are compared for size corrections.",
          ),
        );
      }

      if (comparison.corrections.length > 0) {
        children.push(
          el(
            "p",
            {},
            `Size corrections: ${formatCorrectionCounts(comparison.corrections)}.`,
          ),
        );
        children.push(el("p", {}, formatTotalLine(comparison.totals)));
        children.push(
          el(
            "ul",
            {},
            ...comparison.corrections.map((entry) =>
              el("li", {}, formatCorrectionLine(entry)),
            ),
          ),
        );
      } else if (comparison.status === "ambiguous") {
        children.push(
          el(
            "p",
            {},
            "No unambiguous size corrections could be computed because some labels are repeated.",
          ),
        );
      }

      if (comparison.ambiguous.length > 0) {
        children.push(
          el(
            "p",
            {},
            "Repeated labels were treated conservatively and not matched automatically:",
          ),
        );
        children.push(
          el(
            "ul",
            {},
            ...comparison.ambiguous.map((entry) =>
              el("li", {}, formatAmbiguousLine(entry)),
            ),
          ),
        );
      }

      if (comparison.added.length > 0 || comparison.removed.length > 0) {
        children.push(el("p", {}, "Items present in only one report:"));
        children.push(
          el(
            "ul",
            {},
            ...comparison.removed.map((entry) =>
              el("li", {}, formatUnmatchedLine(entry, "removed")),
            ),
            ...comparison.added.map((entry) =>
              el("li", {}, formatUnmatchedLine(entry, "added")),
            ),
          ),
        );
      }
      break;
    }
  }

  children.push(el("p", {}, READ_ONLY_NOTE));
  return el("section", {}, ...children);
}

/**
 * Appends the read-only size corrections section to an existing picker view
 * without modifying its title, announcement, existing sections, or load score.
 */
export function withOtherItemSizeCorrectionsSection(
  view: PickerView,
  comparison: OtherItemSizeCorrections,
): PickerView {
  return {
    title: view.title,
    body: [...view.body, otherItemSizeCorrectionsSection(comparison)],
    announcement: view.announcement,
  };
}

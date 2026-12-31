import {
  loadedItemsView,
  type LoadedRow,
  type LoadedSnapshot,
} from "./loaded-items.ts";
import type { OtherItem, OtherItemsReport } from "./other-items.ts";
import { el, type PickerView, type ViewElement } from "./picker-view.ts";

export type { OtherItem, OtherItemsReport };

export type OutsideOccurrence = {
  readonly kind: "skill" | "tool";
  readonly name: string;
  readonly tokens: number | null;
};

export type OutsideKindSummary = {
  readonly kind: "skill" | "tool";
  readonly count: number;
  readonly knownTokens: number;
  readonly unknownSizes: number;
  readonly entries: readonly OutsideOccurrence[];
};

export type LoadedSideOccurrence = {
  readonly id: string;
  readonly kind: "skill" | "tool";
  readonly name: string;
  readonly tokens: number;
  readonly section: "loaded" | "staying";
};

export type NameMatchKind = "same-kind" | "cross-kind" | "both";

export type SharedNameEntry = {
  readonly name: string;
  readonly matchKind: NameMatchKind;
  readonly loadedEntries: readonly LoadedSideOccurrence[];
  readonly stayingEntries: readonly LoadedSideOccurrence[];
  readonly outsideEntries: readonly OutsideOccurrence[];
  readonly outsideByKind: readonly OutsideKindSummary[];
  readonly canUnloadFromLoaded: boolean;
  readonly explanation: string;
};

export type NameCrosscheckSummary = {
  readonly sharedNameCount: number;
  readonly loadedOccurrenceCount: number;
  readonly stayingOccurrenceCount: number;
  readonly outsideOccurrenceCount: number;
  readonly outsideKnownTokens: number;
  readonly outsideUnknownSizes: number;
  readonly crossKindNameCount: number;
};

export type NameCrosscheckResult =
  | {
      readonly supported: true;
      readonly matches: readonly SharedNameEntry[];
      readonly summary: NameCrosscheckSummary;
    }
  | {
      readonly supported: false;
      readonly reason: string;
    };

const SECTION_HEADING = "Shared names across sections";
const LOADED_SECTION_NAME = "Loaded items";
const STAYING_SECTION_NAME = "Unloaded, but still counting";
const OUTSIDE_SECTION_NAME = "Not loaded by Tool Belts";

const INTRO_NOTE =
  "Displayed names are compared across sections without merging identities or subtracting either size. Tool Belts can unload only from Loaded items; items reported under Not loaded by Tool Belts have no unload action.";

function assertValidOtherTokens(tokens: number | null): void {
  if (tokens === null) return;
  if (typeof tokens !== "number" || !Number.isFinite(tokens) || tokens < 0) {
    throw new RangeError(
      "Item token size must be a finite non-negative number or null",
    );
  }
}

function assertValidLoadedTokens(tokens: number): void {
  if (typeof tokens !== "number" || !Number.isFinite(tokens) || tokens < 0) {
    throw new RangeError(
      "Loaded item token size must be a finite non-negative number",
    );
  }
}

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareLoadedOccurrences(
  a: LoadedSideOccurrence,
  b: LoadedSideOccurrence,
): number {
  if (a.tokens !== b.tokens) return b.tokens - a.tokens;
  const byKind = compareCodeUnits(a.kind, b.kind);
  if (byKind !== 0) return byKind;
  return compareCodeUnits(a.id, b.id);
}

function compareOutsideOccurrences(
  a: OutsideOccurrence,
  b: OutsideOccurrence,
): number {
  if (a.tokens === null && b.tokens !== null) return 1;
  if (a.tokens !== null && b.tokens === null) return -1;
  if (a.tokens !== null && b.tokens !== null && a.tokens !== b.tokens) {
    return b.tokens - a.tokens;
  }
  return compareCodeUnits(a.kind, b.kind);
}

function formatTokenEstimate(tokens: number | null): string {
  if (tokens === null) return "Size not known";
  return `about ${tokens} tokens (estimate)`;
}

function formatMatchKindLabel(matchKind: NameMatchKind): string {
  switch (matchKind) {
    case "same-kind":
      return "same kind";
    case "cross-kind":
      return "cross-kind";
    case "both":
      return "same kind and cross-kind";
  }
}

function determineMatchKind(
  toolBeltsEntries: readonly LoadedSideOccurrence[],
  outsideEntries: readonly OutsideOccurrence[],
): NameMatchKind {
  let hasSameKind = false;
  let hasCrossKind = false;

  for (const tb of toolBeltsEntries) {
    for (const outside of outsideEntries) {
      if (tb.kind === outside.kind) {
        hasSameKind = true;
      } else {
        hasCrossKind = true;
      }
      if (hasSameKind && hasCrossKind) return "both";
    }
  }

  return hasCrossKind ? "cross-kind" : "same-kind";
}

function buildOutsideByKind(
  entries: readonly OutsideOccurrence[],
): OutsideKindSummary[] {
  const result: OutsideKindSummary[] = [];
  for (const kind of ["skill", "tool"] as const) {
    const kindEntries = entries
      .filter((entry) => entry.kind === kind)
      .sort(compareOutsideOccurrences);
    if (kindEntries.length === 0) continue;

    let knownTokens = 0;
    let unknownSizes = 0;
    for (const entry of kindEntries) {
      if (entry.tokens === null) {
        unknownSizes += 1;
      } else {
        knownTokens += entry.tokens;
      }
    }

    result.push({
      kind,
      count: kindEntries.length,
      knownTokens,
      unknownSizes,
      entries: kindEntries,
    });
  }
  return result;
}

function buildExplanation(
  matchKind: NameMatchKind,
  loadedCount: number,
  stayingCount: number,
): string {
  const parts: string[] = [];
  if (matchKind === "cross-kind") {
    parts.push("Different kinds share this displayed name.");
  } else if (matchKind === "both") {
    parts.push(
      "Both same-kind and different-kind entries share this displayed name.",
    );
  }
  parts.push("Identities are not merged and neither size is subtracted.");
  if (loadedCount > 0 && stayingCount > 0) {
    parts.push(
      `Tool Belts can unload only from ${LOADED_SECTION_NAME}; ${STAYING_SECTION_NAME} entries clear in a new session, and Tool Belts cannot unload from ${OUTSIDE_SECTION_NAME}.`,
    );
  } else if (loadedCount > 0) {
    parts.push(
      `Tool Belts can unload only from ${LOADED_SECTION_NAME}, not from ${OUTSIDE_SECTION_NAME}.`,
    );
  } else {
    parts.push(
      `Tool Belts cannot unload from ${STAYING_SECTION_NAME} (a new session clears them) or from ${OUTSIDE_SECTION_NAME}.`,
    );
  }
  return parts.join(" ");
}

function indexLoadedRows(
  rows: readonly LoadedRow[],
  section: "loaded" | "staying",
  target: Map<string, LoadedSideOccurrence[]>,
): void {
  for (const row of rows) {
    assertValidLoadedTokens(row.tokens);
    let bucket = target.get(row.name);
    if (bucket === undefined) {
      bucket = [];
      target.set(row.name, bucket);
    }
    bucket.push({
      id: row.id,
      kind: row.kind,
      name: row.name,
      tokens: row.tokens,
      section,
    });
  }
}

export function crosscheckOtherItemNames(
  report: OtherItemsReport,
  snapshot: LoadedSnapshot,
): NameCrosscheckResult {
  if (!report.supported) {
    return { supported: false, reason: report.reason };
  }

  const loadedByName = new Map<string, LoadedSideOccurrence[]>();
  const stayingByName = new Map<string, LoadedSideOccurrence[]>();
  indexLoadedRows(snapshot.loaded, "loaded", loadedByName);
  indexLoadedRows(snapshot.staying, "staying", stayingByName);

  const outsideByName = new Map<string, OutsideOccurrence[]>();
  for (const item of report.items) {
    assertValidOtherTokens(item.tokens);
    let bucket = outsideByName.get(item.name);
    if (bucket === undefined) {
      bucket = [];
      outsideByName.set(item.name, bucket);
    }
    bucket.push({
      kind: item.kind,
      name: item.name,
      tokens: item.tokens,
    });
  }

  const sharedNames = new Set<string>();
  for (const name of outsideByName.keys()) {
    if (loadedByName.has(name) || stayingByName.has(name)) {
      sharedNames.add(name);
    }
  }

  const sortedNames = [...sharedNames].sort(compareCodeUnits);
  const matches: SharedNameEntry[] = [];

  let loadedOccurrenceCount = 0;
  let stayingOccurrenceCount = 0;
  let outsideOccurrenceCount = 0;
  let outsideKnownTokens = 0;
  let outsideUnknownSizes = 0;
  let crossKindNameCount = 0;

  for (const name of sortedNames) {
    const loadedEntries = [...(loadedByName.get(name) ?? [])].sort(
      compareLoadedOccurrences,
    );
    const stayingEntries = [...(stayingByName.get(name) ?? [])].sort(
      compareLoadedOccurrences,
    );
    const outsideEntries = [...(outsideByName.get(name) ?? [])].sort(
      compareOutsideOccurrences,
    );

    const matchKind = determineMatchKind(
      [...loadedEntries, ...stayingEntries],
      outsideEntries,
    );
    const outsideByKind = buildOutsideByKind(outsideEntries);

    loadedOccurrenceCount += loadedEntries.length;
    stayingOccurrenceCount += stayingEntries.length;
    outsideOccurrenceCount += outsideEntries.length;
    for (const group of outsideByKind) {
      outsideKnownTokens += group.knownTokens;
      outsideUnknownSizes += group.unknownSizes;
    }
    if (matchKind === "cross-kind" || matchKind === "both") {
      crossKindNameCount += 1;
    }

    matches.push({
      name,
      matchKind,
      loadedEntries,
      stayingEntries,
      outsideEntries,
      outsideByKind,
      canUnloadFromLoaded: loadedEntries.length > 0,
      explanation: buildExplanation(
        matchKind,
        loadedEntries.length,
        stayingEntries.length,
      ),
    });
  }

  return {
    supported: true,
    matches,
    summary: {
      sharedNameCount: matches.length,
      loadedOccurrenceCount,
      stayingOccurrenceCount,
      outsideOccurrenceCount,
      outsideKnownTokens,
      outsideUnknownSizes,
      crossKindNameCount,
    },
  };
}

function formatSummaryLine(summary: NameCrosscheckSummary): string {
  const nameText =
    summary.sharedNameCount === 1
      ? "1 shared name"
      : `${summary.sharedNameCount} shared names`;
  const outsideText =
    summary.outsideOccurrenceCount === 1
      ? "1 outside occurrence"
      : `${summary.outsideOccurrenceCount} outside occurrences`;
  const sizeParts: string[] = [];
  if (summary.outsideUnknownSizes === summary.outsideOccurrenceCount) {
    sizeParts.push("Size not known");
  } else {
    sizeParts.push(`about ${summary.outsideKnownTokens} tokens (estimate)`);
    if (summary.outsideUnknownSizes > 0) {
      sizeParts.push(
        summary.outsideUnknownSizes === 1
          ? "1 item of unknown size"
          : `${summary.outsideUnknownSizes} items of unknown size`,
      );
    }
  }
  const crossText =
    summary.crossKindNameCount === 0
      ? ""
      : `; ${summary.crossKindNameCount} cross-kind`;
  return `${nameText}: ${summary.loadedOccurrenceCount} in ${LOADED_SECTION_NAME}, ${summary.stayingOccurrenceCount} in ${STAYING_SECTION_NAME}, ${outsideText} (${sizeParts.join(", plus ")})${crossText}.`;
}

function formatToolBeltsSide(entry: SharedNameEntry): string {
  const parts: string[] = [];
  if (entry.loadedEntries.length > 0) {
    const items = entry.loadedEntries
      .map((row) => `${row.kind} ${formatTokenEstimate(row.tokens)}`)
      .join(", ");
    parts.push(
      `${LOADED_SECTION_NAME} (${entry.loadedEntries.length}): ${items}`,
    );
  }
  if (entry.stayingEntries.length > 0) {
    const items = entry.stayingEntries
      .map((row) => `${row.kind} ${formatTokenEstimate(row.tokens)}`)
      .join(", ");
    parts.push(
      `${STAYING_SECTION_NAME} (${entry.stayingEntries.length}): ${items}`,
    );
  }
  return parts.join("; ");
}

function formatOutsideKindSummary(group: OutsideKindSummary): string {
  const occurrenceWord = group.count === 1 ? "occurrence" : "occurrences";
  const sizes = group.entries
    .map((entry) => formatTokenEstimate(entry.tokens))
    .join(", ");
  return `${OUTSIDE_SECTION_NAME} ${group.kind} (${group.count} ${occurrenceWord}): ${sizes}`;
}

function formatMatchItem(entry: SharedNameEntry): ViewElement {
  const outsideText = entry.outsideByKind
    .map(formatOutsideKindSummary)
    .join("; ");
  return el(
    "li",
    {},
    `${entry.name} (${formatMatchKindLabel(entry.matchKind)}): ${formatToolBeltsSide(entry)}. ${outsideText}. ${entry.explanation}`,
  );
}

export function otherItemsNameCrosscheckSection(
  report: OtherItemsReport,
  snapshot: LoadedSnapshot,
): ViewElement {
  const result = crosscheckOtherItemNames(report, snapshot);
  if (!result.supported) {
    return el(
      "section",
      {},
      el("h2", {}, SECTION_HEADING),
      el(
        "p",
        {},
        `Cannot compare outside names because this agent does not report them: ${result.reason}`,
      ),
      el("p", {}, `Tool Belts can unload only from ${LOADED_SECTION_NAME}.`),
    );
  }

  if (result.matches.length === 0) {
    return el(
      "section",
      {},
      el("h2", {}, SECTION_HEADING),
      el("p", {}, "No displayed names appear in both sections."),
      el("p", {}, `Tool Belts can unload only from ${LOADED_SECTION_NAME}.`),
    );
  }

  return el(
    "section",
    {},
    el("h2", {}, SECTION_HEADING),
    el("p", {}, INTRO_NOTE),
    el("p", {}, formatSummaryLine(result.summary)),
    el("ul", {}, ...result.matches.map((entry) => formatMatchItem(entry))),
  );
}

export function loadedItemsWithNameCrosscheckView(
  snapshot: LoadedSnapshot,
  otherReport?: OtherItemsReport,
  notice?: string,
): PickerView {
  // Keep this candidate view unwired while OtherItemsReport has no stable
  // attribution for Tool Belts' own entries. A matching name alone cannot
  // distinguish one of those entries from a separate outside item.
  const base = loadedItemsView(snapshot, notice);
  if (otherReport === undefined) {
    return base;
  }

  const section = otherItemsNameCrosscheckSection(otherReport, snapshot);
  return {
    title: base.title,
    body: [...base.body, section],
    announcement: base.announcement,
  };
}

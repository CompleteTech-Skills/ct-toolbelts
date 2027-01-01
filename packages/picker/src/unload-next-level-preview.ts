import type { LoadScoreLevel } from "../../core/src/load-score.ts";
import {
  loadedItemsView,
  sortBySize,
  type LoadedRow,
  type LoadedSnapshot,
} from "./loaded-items.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import type { NewSessionSupport } from "./retained-items.ts";
import { scoreWarningText, type ScoreWarning } from "./score-warning.ts";

export type UnloadItemProjection =
  | {
      readonly status: "known";
      readonly warning: ScoreWarning;
      readonly staysInContext: boolean;
    }
  | {
      readonly status: "unknown";
      readonly reason?: string;
    };

export type UnloadLevelEffect =
  "lowers-level" | "same-level" | "raises-level" | "unknown";

export type UnloadNextLevelItem = {
  readonly row: LoadedRow;
  readonly effect: UnloadLevelEffect;
  readonly projectedWarning: ScoreWarning | null;
  readonly staysInContext: boolean | null;
  readonly couldLowerLevel: boolean;
  readonly summary: string;
};

export type UnloadNextLevelPreviewOptions = {
  readonly notice?: string;
  readonly newSession?: NewSessionSupport;
};

export type UnloadNextLevelPreview = {
  readonly currentWarning: ScoreWarning;
  readonly items: readonly UnloadNextLevelItem[];
  readonly loweringItemIds: readonly string[];
  readonly unknownItemIds: readonly string[];
  readonly stayingItemIds: readonly string[];
  readonly note: string;
  readonly view: PickerView;
};

const LEVEL_RANK: Readonly<Record<LoadScoreLevel, number>> = {
  good: 0,
  warning: 1,
  "slow-down": 2,
  "strong-warning": 3,
};

const PREVIEW_NOTE =
  "Read-only preview based on caller-supplied projections. It does not unload items or guarantee savings; rely on the refreshed snapshot after an action.";

function assertUniqueIds(rows: readonly LoadedRow[]): void {
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.id)) {
      throw new RangeError(`Duplicate loaded item id: ${row.id}`);
    }
    seen.add(row.id);
  }
}

function ownProjection(
  projections: Readonly<Record<string, UnloadItemProjection>>,
  itemId: string,
): UnloadItemProjection | undefined {
  return Object.hasOwn(projections, itemId) ? projections[itemId] : undefined;
}

function classifyItem(
  row: LoadedRow,
  currentWarning: ScoreWarning,
  projection: UnloadItemProjection | undefined,
): UnloadNextLevelItem {
  if (projection === undefined) {
    return Object.freeze({
      row: Object.freeze({ ...row }),
      effect: "unknown",
      projectedWarning: null,
      staysInContext: null,
      couldLowerLevel: false,
      summary:
        "Projected score unknown: no projection was supplied. Retention is uncertain; no savings are promised.",
    });
  }

  if (projection.status === "unknown") {
    const detail = projection.reason?.trim() ?? "";
    const reasonText = detail === "" ? "" : ` ${detail}`;
    return Object.freeze({
      row: Object.freeze({ ...row }),
      effect: "unknown",
      projectedWarning: null,
      staysInContext: null,
      couldLowerLevel: false,
      summary: `Projected score unknown:${reasonText} Retention is uncertain; no savings are promised.`,
    });
  }

  const projectedWarning = Object.freeze({ ...projection.warning });
  const staysNote = projection.staysInContext
    ? " Expected to stay in context."
    : "";

  if (currentWarning.level === null || projectedWarning.level === null) {
    return Object.freeze({
      row: Object.freeze({ ...row }),
      effect: "unknown",
      projectedWarning,
      staysInContext: projection.staysInContext,
      couldLowerLevel: false,
      summary: `Projected: ${projectedWarning.score} (${projectedWarning.label}). Context capacity is unknown, so a warning level change cannot be determined.${staysNote}`,
    });
  }

  const currentRank = LEVEL_RANK[currentWarning.level];
  const projectedRank = LEVEL_RANK[projectedWarning.level];

  if (projectedRank < currentRank) {
    return Object.freeze({
      row: Object.freeze({ ...row }),
      effect: "lowers-level",
      projectedWarning,
      staysInContext: projection.staysInContext,
      couldLowerLevel: true,
      summary: `Projected: ${projectedWarning.score} (${projectedWarning.label}) — could lower warning from ${currentWarning.label} to ${projectedWarning.label}.${staysNote}`,
    });
  }

  if (projectedRank > currentRank) {
    return Object.freeze({
      row: Object.freeze({ ...row }),
      effect: "raises-level",
      projectedWarning,
      staysInContext: projection.staysInContext,
      couldLowerLevel: false,
      summary: `Projected: ${projectedWarning.score} (${projectedWarning.label}) — raises warning from ${currentWarning.label} to ${projectedWarning.label}.${staysNote}`,
    });
  }

  return Object.freeze({
    row: Object.freeze({ ...row }),
    effect: "same-level",
    projectedWarning,
    staysInContext: projection.staysInContext,
    couldLowerLevel: false,
    summary: `Projected: ${projectedWarning.score} (${projectedWarning.label}) — stays at ${projectedWarning.label}.${staysNote}`,
  });
}

function controlDisplayLabels(baseView: PickerView): string[] {
  const section = baseView.body.find(isLoadedItemsSection);
  if (section === undefined || typeof section === "string") return [];
  const list = section.children.find(
    (child) => typeof child !== "string" && child.tag === "ul",
  );
  if (list === undefined || typeof list === "string") return [];
  return list.children.map((listItem) => {
    if (typeof listItem === "string") return "";
    const form = listItem.children.find(
      (child) => typeof child !== "string" && child.tag === "form",
    );
    if (form === undefined || typeof form === "string") return "";
    const button = form.children.find(
      (child) => typeof child !== "string" && child.tag === "button",
    );
    if (button === undefined || typeof button === "string") return "";
    const text = button.children.find((child) => typeof child === "string");
    if (text === undefined) return "";
    return text.startsWith("Unload ") ? text.slice("Unload ".length) : text;
  });
}

function previewSummaryLine(
  currentWarning: ScoreWarning,
  items: readonly UnloadNextLevelItem[],
  displayLabels: readonly string[],
): string {
  if (items.length === 0) {
    return "No loaded items to preview.";
  }
  if (currentWarning.level === null) {
    return "Context capacity is unknown, so no single removal can be shown to lower the warning level.";
  }
  const loweringLabels: string[] = [];
  for (let index = 0; index < items.length; index += 1) {
    if (items[index].couldLowerLevel) {
      loweringLabels.push(displayLabels[index] ?? items[index].row.name);
    }
  }
  if (loweringLabels.length === 0) {
    const hasUnknown = items.some((item) => item.effect === "unknown");
    return hasUnknown
      ? "No single removal is known to lower the warning level. Some projected warning level changes are unknown."
      : `No single removal is projected to lower the warning from ${currentWarning.label}.`;
  }
  return `Could lower warning from ${currentWarning.label}: ${loweringLabels.join(", ")}.`;
}

function isLoadedItemsSection(node: ViewNode): boolean {
  if (typeof node === "string" || node.tag !== "section") return false;
  const heading = node.children[0];
  return (
    typeof heading !== "string" &&
    heading !== undefined &&
    heading.tag === "h2" &&
    heading.children.length === 1 &&
    heading.children[0] === "Loaded items"
  );
}

function decorateLoadedSection(
  section: ViewNode,
  items: readonly UnloadNextLevelItem[],
  summaryLine: string,
): ViewNode {
  if (typeof section === "string") return section;

  const newChildren: ViewNode[] = [];
  for (const child of section.children) {
    if (typeof child !== "string" && child.tag === "h2") {
      newChildren.push(
        child,
        el("p", {}, summaryLine),
        el("p", {}, PREVIEW_NOTE),
      );
      continue;
    }
    if (typeof child !== "string" && child.tag === "ul") {
      const listItems = child.children.map((listItem, index) => {
        const entry = items[index];
        if (typeof listItem === "string" || entry === undefined) {
          return listItem;
        }
        return el(
          listItem.tag,
          listItem.attrs,
          ...listItem.children,
          el("p", {}, entry.summary),
        );
      });
      newChildren.push(el(child.tag, child.attrs, ...listItems));
      continue;
    }
    newChildren.push(child);
  }

  return el(section.tag, section.attrs, ...newChildren);
}

/**
 * Compose the size-ordered loaded items view with caller-supplied single-item
 * unload projections. Does not execute unloads or invent retention facts.
 */
export function previewUnloadNextLevel(
  snapshot: LoadedSnapshot,
  projections: Readonly<Record<string, UnloadItemProjection>>,
  options: UnloadNextLevelPreviewOptions = {},
): UnloadNextLevelPreview {
  assertUniqueIds(snapshot.loaded);
  const sortedLoaded = sortBySize(snapshot.loaded);
  const currentWarning = Object.freeze({ ...snapshot.warning });

  const items = Object.freeze(
    sortedLoaded.map((row) =>
      classifyItem(row, currentWarning, ownProjection(projections, row.id)),
    ),
  );

  const loweringItemIds = Object.freeze(
    items.filter((item) => item.couldLowerLevel).map((item) => item.row.id),
  );
  const unknownItemIds = Object.freeze(
    items
      .filter((item) => item.effect === "unknown")
      .map((item) => item.row.id),
  );
  const stayingItemIds = Object.freeze(
    items
      .filter((item) => item.staysInContext === true)
      .map((item) => item.row.id),
  );

  const baseView = loadedItemsView(
    snapshot,
    options.notice,
    options.newSession,
  );
  const displayLabels = controlDisplayLabels(baseView);
  const summaryLine = previewSummaryLine(currentWarning, items, displayLabels);
  const body = baseView.body.map((node) =>
    isLoadedItemsSection(node)
      ? decorateLoadedSection(node, items, summaryLine)
      : node,
  );

  const announcementParts = [scoreWarningText(currentWarning), summaryLine];
  if (baseView.announcement !== null) {
    announcementParts.push(baseView.announcement);
  }

  const view: PickerView = {
    title: baseView.title,
    body,
    announcement: announcementParts.join(" "),
  };

  return Object.freeze({
    currentWarning,
    items,
    loweringItemIds,
    unknownItemIds,
    stayingItemIds,
    note: PREVIEW_NOTE,
    view,
  });
}

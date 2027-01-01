import type { LoadedRow, LoadedSnapshot } from "./loaded-items.ts";
import {
  summarizeOtherItems,
  type OtherItem,
  type OtherItemsReport,
  type OtherItemsSummary,
} from "./other-items.ts";
import { filterOtherItems } from "./other-usage-summary.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

export type AttributionSource = "loaded" | "staying" | "both";

export type AttributionShiftItem = OtherItem & {
  attribution: AttributionSource;
  previousState: AttributionSource | "separate";
  currentState: AttributionSource | "separate";
};

export type OtherItemsAttributionShift =
  | {
      supported: false;
      reason: string;
      nowSeparate: readonly [];
      noLongerSeparate: readonly [];
      retainedStillExcluded: readonly [];
      beforeSummary: null;
      afterSummary: null;
    }
  | {
      supported: true;
      nowSeparate: readonly AttributionShiftItem[];
      noLongerSeparate: readonly AttributionShiftItem[];
      retainedStillExcluded: readonly AttributionShiftItem[];
      beforeSummary: OtherItemsSummary;
      afterSummary: OtherItemsSummary;
    };

const SECTION_HEADING = "Changes in separate inventory attribution";
const CONTEXT_NOTE =
  "These changes reflect Tool Belts attribution against the same agent report. They do not change either snapshot warning or load score, and Tool Belts cannot unload items shown separately.";

function itemKey(item: { kind: "skill" | "tool"; name: string }): string {
  return `${item.kind}\0${item.name}`;
}

function attributionMap(
  snapshot: LoadedSnapshot,
): Map<string, AttributionSource> {
  const map = new Map<string, AttributionSource>();
  const addRows = (
    rows: readonly LoadedRow[],
    source: "loaded" | "staying",
  ) => {
    for (const row of rows) {
      const key = itemKey(row);
      const existing = map.get(key);
      if (existing === undefined) {
        map.set(key, source);
      } else if (existing !== source) {
        map.set(key, "both");
      }
    }
  };
  addRows(snapshot.loaded, "loaded");
  addRows(snapshot.staying, "staying");
  return map;
}

function compareShiftItems(a: OtherItem, b: OtherItem): number {
  if (a.tokens === null && b.tokens !== null) return 1;
  if (a.tokens !== null && b.tokens === null) return -1;
  if (a.tokens !== null && b.tokens !== null && a.tokens !== b.tokens) {
    return b.tokens - a.tokens;
  }
  if (a.name < b.name) return -1;
  if (a.name > b.name) return 1;
  if (a.kind < b.kind) return -1;
  if (a.kind > b.kind) return 1;
  return 0;
}

function formatSize(tokens: number | null): string {
  return tokens === null
    ? "Size not known"
    : `about ${tokens} tokens (estimate)`;
}

function formatSummaryLine(summary: OtherItemsSummary): string {
  if (summary.count === 0) return "None reported";
  const countText = summary.count === 1 ? "1 item" : `${summary.count} items`;
  if (summary.unknownSizes === summary.count) {
    return `${countText}: Size not known`;
  }
  const estimate = `about ${summary.knownTokens} tokens (estimate)`;
  if (summary.unknownSizes > 0) {
    const unknownText =
      summary.unknownSizes === 1
        ? "1 item of unknown size"
        : `${summary.unknownSizes} items of unknown size`;
    return `${countText}: ${estimate}, plus ${unknownText}`;
  }
  return `${countText}: ${estimate}`;
}

function describeNowSeparate(item: AttributionShiftItem): string {
  const base = `${item.kind} ${item.name}: ${formatSize(item.tokens)}`;
  if (item.previousState === "staying") {
    return `${base} (previously retained in context by Tool Belts, now counted separately)`;
  }
  if (item.previousState === "both") {
    return `${base} (previously loaded and retained by Tool Belts, now counted separately)`;
  }
  return `${base} (no longer attributed to Tool Belts, now counted separately)`;
}

function describeNoLongerSeparate(item: AttributionShiftItem): string {
  const base = `${item.kind} ${item.name}: ${formatSize(item.tokens)}`;
  if (item.currentState === "staying") {
    return `${base} (now retained in context by Tool Belts, no longer shown separately)`;
  }
  if (item.currentState === "both") {
    return `${base} (now loaded and retained by Tool Belts, no longer shown separately)`;
  }
  return `${base} (now loaded by Tool Belts, no longer shown separately)`;
}

function describeRetainedStillExcluded(item: AttributionShiftItem): string {
  return `${item.kind} ${item.name}: ${formatSize(item.tokens)} (unloaded, still retained in context by Tool Belts; remains excluded from separate inventory)`;
}

export function describeOtherItemsAttributionShift(
  report: OtherItemsReport,
  previous: LoadedSnapshot,
  current: LoadedSnapshot,
): OtherItemsAttributionShift {
  const beforeFiltered = filterOtherItems(report, previous);
  const afterFiltered = filterOtherItems(report, current);

  if (!report.supported) {
    return {
      supported: false,
      reason: report.reason,
      nowSeparate: [],
      noLongerSeparate: [],
      retainedStillExcluded: [],
      beforeSummary: null,
      afterSummary: null,
    };
  }
  if (!beforeFiltered.supported) {
    return {
      supported: false,
      reason: beforeFiltered.reason,
      nowSeparate: [],
      noLongerSeparate: [],
      retainedStillExcluded: [],
      beforeSummary: null,
      afterSummary: null,
    };
  }
  if (!afterFiltered.supported) {
    return {
      supported: false,
      reason: afterFiltered.reason,
      nowSeparate: [],
      noLongerSeparate: [],
      retainedStillExcluded: [],
      beforeSummary: null,
      afterSummary: null,
    };
  }

  const beforeSummary = summarizeOtherItems(beforeFiltered.items);
  const afterSummary = summarizeOtherItems(afterFiltered.items);

  const beforeAttr = attributionMap(previous);
  const afterAttr = attributionMap(current);

  const beforeSeparateKeys = new Set(
    beforeFiltered.items.map((item) => itemKey(item)),
  );
  const afterSeparateKeys = new Set(
    afterFiltered.items.map((item) => itemKey(item)),
  );

  const nowSeparate: AttributionShiftItem[] = [];
  for (const item of afterFiltered.items) {
    const key = itemKey(item);
    if (!beforeSeparateKeys.has(key)) {
      const previousState = beforeAttr.get(key) ?? "loaded";
      nowSeparate.push({
        ...item,
        attribution: previousState,
        previousState,
        currentState: "separate",
      });
    }
  }

  const noLongerSeparate: AttributionShiftItem[] = [];
  for (const item of beforeFiltered.items) {
    const key = itemKey(item);
    if (!afterSeparateKeys.has(key)) {
      const currentState = afterAttr.get(key) ?? "loaded";
      noLongerSeparate.push({
        ...item,
        attribution: currentState,
        previousState: "separate",
        currentState,
      });
    }
  }

  const retainedStillExcluded: AttributionShiftItem[] = [];
  for (const item of report.items) {
    const key = itemKey(item);
    if (beforeSeparateKeys.has(key) || afterSeparateKeys.has(key)) continue;
    const prevSource = beforeAttr.get(key);
    const currSource = afterAttr.get(key);
    if (
      (prevSource === "loaded" || prevSource === "both") &&
      (currSource === "staying" || currSource === "both") &&
      prevSource !== currSource
    ) {
      retainedStillExcluded.push({
        ...item,
        attribution: "staying",
        previousState: prevSource,
        currentState: currSource,
      });
    }
  }

  nowSeparate.sort(compareShiftItems);
  noLongerSeparate.sort(compareShiftItems);
  retainedStillExcluded.sort(compareShiftItems);

  return {
    supported: true,
    nowSeparate,
    noLongerSeparate,
    retainedStillExcluded,
    beforeSummary,
    afterSummary,
  };
}

export function otherItemsAttributionShiftSection(
  report: OtherItemsReport,
  previous: LoadedSnapshot,
  current: LoadedSnapshot,
): ViewElement {
  const shift = describeOtherItemsAttributionShift(report, previous, current);

  if (!shift.supported) {
    return el(
      "section",
      {},
      el("h2", {}, SECTION_HEADING),
      el("p", {}, `This agent does not report other items: ${shift.reason}`),
      el("p", {}, CONTEXT_NOTE),
    );
  }

  const children: ViewNode[] = [
    el("h2", {}, SECTION_HEADING),
    el(
      "p",
      {},
      `Before: ${formatSummaryLine(shift.beforeSummary)}. After: ${formatSummaryLine(shift.afterSummary)}.`,
    ),
  ];

  const hasChanges =
    shift.nowSeparate.length > 0 ||
    shift.noLongerSeparate.length > 0 ||
    shift.retainedStillExcluded.length > 0;

  if (!hasChanges) {
    children.push(
      el(
        "p",
        {},
        "No attribution changes between these snapshots for the reported items.",
      ),
    );
  }

  if (shift.nowSeparate.length > 0) {
    children.push(
      el("h3", {}, "Now counted separately"),
      el(
        "ul",
        {},
        ...shift.nowSeparate.map((item) =>
          el("li", {}, describeNowSeparate(item)),
        ),
      ),
    );
  }

  if (shift.noLongerSeparate.length > 0) {
    children.push(
      el("h3", {}, "No longer shown separately"),
      el(
        "ul",
        {},
        ...shift.noLongerSeparate.map((item) =>
          el("li", {}, describeNoLongerSeparate(item)),
        ),
      ),
    );
  }

  if (shift.retainedStillExcluded.length > 0) {
    children.push(
      el("h3", {}, "Unloaded but still in context"),
      el(
        "ul",
        {},
        ...shift.retainedStillExcluded.map((item) =>
          el("li", {}, describeRetainedStillExcluded(item)),
        ),
      ),
    );
  }

  children.push(el("p", {}, CONTEXT_NOTE));

  return el("section", {}, ...children);
}

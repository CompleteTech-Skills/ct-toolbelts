import {
  otherItemsSection,
  summarizeOtherItems,
  type OtherItemsReport,
  type OtherItemsSummary,
} from "./other-items.ts";
import { el, type ViewElement } from "./picker-view.ts";

export type {
  OtherItem,
  OtherItemsReport,
  OtherItemsSummary,
} from "./other-items.ts";

export type OutsideItemsReportTracker = {
  readonly lastSupported: OtherItemsReport | null;
  readonly lastSupportedSummary: OtherItemsSummary | null;
  readonly missingReports: number;
};

export type OutsideItemsReportGapState = {
  readonly kind: "supported" | "gap" | "recovered";
  readonly missingReports: number;
  readonly previousSummary: OtherItemsSummary | null;
  readonly currentSummary: OtherItemsSummary | null;
  readonly comparable: boolean;
};

export type OutsideItemsReportGapResult = {
  readonly tracker: OutsideItemsReportTracker;
  readonly state: OutsideItemsReportGapState;
  readonly message: string;
  readonly section: ViewElement;
};

function formatSummary(summary: OtherItemsSummary): string {
  const count = summary.count === 1 ? "1 item" : `${summary.count} items`;
  if (summary.count === 0) return "0 items";
  if (summary.unknownSizes === summary.count) return `${count}: size not known`;
  const known = `about ${summary.knownTokens} tokens (estimate)`;
  if (summary.unknownSizes === 0) return `${count}: ${known}`;
  const unknown =
    summary.unknownSizes === 1
      ? "1 item of unknown size"
      : `${summary.unknownSizes} items of unknown size`;
  return `${count}: ${known}, plus ${unknown}`;
}

function totalChanges(
  previous: OtherItemsSummary,
  current: OtherItemsSummary,
): string {
  const changes: string[] = [];
  if (previous.count !== current.count) {
    const delta = current.count - previous.count;
    changes.push(`${delta > 0 ? "+" : ""}${delta} items`);
  }
  if (previous.knownTokens !== current.knownTokens) {
    const delta = current.knownTokens - previous.knownTokens;
    changes.push(`${delta > 0 ? "+" : ""}${delta} estimated known tokens`);
  }
  if (previous.unknownSizes !== current.unknownSizes) {
    const delta = current.unknownSizes - previous.unknownSizes;
    changes.push(`${delta > 0 ? "+" : ""}${delta} unknown-size items`);
  }
  return changes.length === 0
    ? "Reported totals are unchanged."
    : `Reported total changes: ${changes.join(", ")}.`;
}

export function createOutsideItemsReportTracker(): OutsideItemsReportTracker {
  return {
    lastSupported: null,
    lastSupportedSummary: null,
    missingReports: 0,
  };
}

export function observeOutsideItemsReport(
  tracker: OutsideItemsReportTracker,
  report: OtherItemsReport,
): OutsideItemsReportGapResult {
  const previousSummary = tracker.lastSupportedSummary;
  const currentSummary = report.supported
    ? summarizeOtherItems(report.items)
    : null;
  const recovering = report.supported && tracker.missingReports > 0;
  const kind = !report.supported
    ? "gap"
    : recovering
      ? "recovered"
      : "supported";
  const comparable = report.supported && previousSummary !== null;
  const missingReports = report.supported ? 0 : tracker.missingReports + 1;

  let message: string;
  if (!report.supported) {
    const countText =
      missingReports === 1 ? "1 report" : `${missingReports} reports`;
    message = `Reporting unavailable (${countText}): ${report.reason}.`;
    if (previousSummary !== null) {
      message += ` Last supported report before the gap: ${formatSummary(previousSummary)}. This is historical; the current inventory is unknown.`;
    } else {
      message +=
        " No supported report has been observed, so there is no previous estimate to show.";
    }
  } else {
    const supportedSummary = summarizeOtherItems(report.items);
    message = `Current reported total: ${formatSummary(supportedSummary)}.`;
    if (previousSummary !== null) {
      message += ` ${totalChanges(previousSummary, supportedSummary)}`;
    } else {
      message += " No earlier supported report is available for comparison.";
    }
    if (recovering) {
      const countText =
        tracker.missingReports === 1
          ? "1 unavailable report"
          : `${tracker.missingReports} unavailable reports`;
      message += ` Reporting returned after ${countText}; changes during the gap are unknown. This does not establish that outside items were removed or reloaded.`;
    }
  }

  const base = otherItemsSection(report);
  const baseChildren = [...base.children];
  if (!report.supported) {
    baseChildren[1] = el("p", {}, `Reporting is unavailable: ${report.reason}`);
  }
  const historical =
    !report.supported && previousSummary !== null
      ? el(
          "p",
          {},
          `Last supported total before reporting became unavailable: ${formatSummary(previousSummary)} (historical estimate).`,
        )
      : null;
  const section = el(
    "section",
    base.attrs,
    baseChildren[0],
    el("p", {}, message),
    ...(historical === null ? [] : [historical]),
    ...baseChildren.slice(1),
  );
  const snapshot = report.supported
    ? Object.freeze({
        supported: true as const,
        items: Object.freeze(
          report.items.map((item) => Object.freeze({ ...item })),
        ),
      })
    : tracker.lastSupported;
  const snapshotSummary = report.supported
    ? Object.freeze({ ...currentSummary! })
    : tracker.lastSupportedSummary;
  const nextTracker: OutsideItemsReportTracker = {
    lastSupported: snapshot,
    lastSupportedSummary: snapshotSummary,
    missingReports,
  };
  return {
    tracker: nextTracker,
    state: {
      kind,
      missingReports,
      previousSummary,
      currentSummary,
      comparable,
    },
    message,
    section,
  };
}

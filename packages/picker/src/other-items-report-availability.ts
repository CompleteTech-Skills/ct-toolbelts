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

export type ReportAvailabilityKind =
  | "initial-supported"
  | "initial-unsupported"
  | "steady-supported"
  | "gap-started"
  | "gap-continued"
  | "gap-reason-changed"
  | "recovered";

export type ReportAvailabilityState = {
  readonly kind: ReportAvailabilityKind;
  readonly previousReason: string | null;
  readonly currentReason: string | null;
  readonly consecutiveMissingReports: number;
  readonly previousMissingReports: number;
  readonly currentSummary: OtherItemsSummary | null;
};

export type ReportAvailabilityTracker = {
  readonly previous: OtherItemsReport | null;
  readonly consecutiveMissingReports: number;
};

export type ReportAvailabilityResult = {
  readonly tracker: ReportAvailabilityTracker;
  readonly state: ReportAvailabilityState;
  readonly message: string;
  readonly section: ViewElement;
};

function formatMissingCount(count: number): string {
  return count === 1 ? "1 missing report" : `${count} missing reports`;
}

function formatSummaryText(summary: OtherItemsSummary): string {
  const countText = summary.count === 1 ? "1 item" : `${summary.count} items`;
  if (summary.unknownSizes === summary.count) {
    return `${countText}: size not known`;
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

export function formatAvailabilityMessage(
  state: ReportAvailabilityState,
): string {
  switch (state.kind) {
    case "initial-supported":
    case "steady-supported": {
      const summary = state.currentSummary;
      if (summary === null || summary.count === 0) {
        return "Inventory reporting is available. No items outside Tool Belts are reported.";
      }
      return `Inventory reporting is available. Current reported total: ${formatSummaryText(summary)}.`;
    }
    case "initial-unsupported":
      return `Reporting gap: this agent does not report items outside Tool Belts (reason: ${state.currentReason}; ${formatMissingCount(state.consecutiveMissingReports)}).`;
    case "gap-started":
      return `Reporting gap started: this agent stopped reporting items outside Tool Belts (reason: ${state.currentReason}; ${formatMissingCount(state.consecutiveMissingReports)}).`;
    case "gap-continued":
      return `Reporting gap continues: this agent still does not report items outside Tool Belts (reason: ${state.currentReason}; ${formatMissingCount(state.consecutiveMissingReports)} consecutive).`;
    case "gap-reason-changed":
      return `Reporting gap continues with a changed reason: from "${state.previousReason}" to "${state.currentReason}" (${formatMissingCount(state.consecutiveMissingReports)} consecutive).`;
    case "recovered": {
      const gapText = formatMissingCount(state.previousMissingReports);
      const summary = state.currentSummary;
      if (summary === null || summary.count === 0) {
        return `Reporting recovered after ${gapText}. No items outside Tool Belts are currently reported; changes during the gap are unknown.`;
      }
      return `Reporting recovered after ${gapText}. Current reported total: ${formatSummaryText(summary)}; changes during the gap are unknown.`;
    }
  }
}

export function createReportAvailabilityTracker(): ReportAvailabilityTracker {
  return { previous: null, consecutiveMissingReports: 0 };
}

export function otherItemsReportAvailabilitySection(
  report: OtherItemsReport,
  state: ReportAvailabilityState,
): ViewElement {
  const baseSection = otherItemsSection(report);
  const message = formatAvailabilityMessage(state);
  return el(
    "section",
    baseSection.attrs,
    baseSection.children[0],
    el("p", {}, message),
    ...baseSection.children.slice(1),
  );
}

export function observeOtherItemsReport(
  tracker: ReportAvailabilityTracker,
  current: OtherItemsReport,
): ReportAvailabilityResult {
  const currentSummary = current.supported
    ? summarizeOtherItems(current.items)
    : null;
  const sectionBase = otherItemsSection(current);
  const previous = tracker.previous;

  let state: ReportAvailabilityState;
  let nextMissing: number;

  if (previous === null) {
    if (current.supported) {
      nextMissing = 0;
      state = {
        kind: "initial-supported",
        previousReason: null,
        currentReason: null,
        consecutiveMissingReports: 0,
        previousMissingReports: 0,
        currentSummary,
      };
    } else {
      nextMissing = 1;
      state = {
        kind: "initial-unsupported",
        previousReason: null,
        currentReason: current.reason,
        consecutiveMissingReports: 1,
        previousMissingReports: 0,
        currentSummary: null,
      };
    }
  } else if (previous.supported && current.supported) {
    nextMissing = 0;
    state = {
      kind: "steady-supported",
      previousReason: null,
      currentReason: null,
      consecutiveMissingReports: 0,
      previousMissingReports: 0,
      currentSummary,
    };
  } else if (previous.supported && !current.supported) {
    nextMissing = 1;
    state = {
      kind: "gap-started",
      previousReason: null,
      currentReason: current.reason,
      consecutiveMissingReports: 1,
      previousMissingReports: 0,
      currentSummary: null,
    };
  } else if (!previous.supported && !current.supported) {
    nextMissing = tracker.consecutiveMissingReports + 1;
    const reasonChanged = previous.reason !== current.reason;
    state = {
      kind: reasonChanged ? "gap-reason-changed" : "gap-continued",
      previousReason: reasonChanged ? previous.reason : null,
      currentReason: current.reason,
      consecutiveMissingReports: nextMissing,
      previousMissingReports: tracker.consecutiveMissingReports,
      currentSummary: null,
    };
  } else {
    // previous unsupported, current supported
    const prevMissing = tracker.consecutiveMissingReports;
    const prevReason = previous.supported ? null : previous.reason;
    nextMissing = 0;
    state = {
      kind: "recovered",
      previousReason: prevReason,
      currentReason: null,
      consecutiveMissingReports: 0,
      previousMissingReports: prevMissing,
      currentSummary,
    };
  }

  const message = formatAvailabilityMessage(state);
  const section = el(
    "section",
    sectionBase.attrs,
    sectionBase.children[0],
    el("p", {}, message),
    ...sectionBase.children.slice(1),
  );

  return {
    tracker: {
      previous: current,
      consecutiveMissingReports: nextMissing,
    },
    state,
    message,
    section,
  };
}

import type { LoadedSnapshot } from "./loaded-items.ts";
import type { OtherItem, OtherItemsReport } from "./other-items.ts";
import {
  BROWSE_OTHER_ITEMS_ACTION,
  otherItemsReportNavigationView,
  type OtherItemsBrowseKind,
  type OtherItemsBrowseSize,
  type OtherItemsReportNavigation,
} from "./other-items-report-navigation.ts";
import { filterOtherItems } from "./other-usage-summary.ts";
import type { ActionValues, PickerView } from "./picker-view.ts";

export { BROWSE_OTHER_ITEMS_ACTION };

export type OtherItemsBrowseRejectionReason =
  | "invalid-action"
  | "invalid-expanded"
  | "invalid-kind"
  | "invalid-size"
  | "reporting-unsupported";

export type OtherItemsBrowseReadResult =
  | {
      ok: true;
      navigation: Required<OtherItemsReportNavigation>;
    }
  | {
      ok: false;
      reason: Exclude<OtherItemsBrowseRejectionReason, "reporting-unsupported">;
      message: string;
    };

export type OtherItemsBrowseControllerInput = {
  report: OtherItemsReport;
  snapshot: LoadedSnapshot;
  navigation?: OtherItemsReportNavigation;
  title?: string;
};

export type OtherItemsBrowseControllerUpdate = {
  report?: OtherItemsReport;
  snapshot?: LoadedSnapshot;
};

export type OtherItemsBrowseControllerResult = {
  accepted: boolean;
  reason?: OtherItemsBrowseRejectionReason;
  navigation: Required<OtherItemsReportNavigation>;
  visibleCount: number | null;
  totalCount: number | null;
  view: PickerView;
};

export type OtherItemsBrowseController = {
  current(): OtherItemsBrowseControllerResult;
  handle(values: ActionValues): OtherItemsBrowseControllerResult;
  update(
    input: OtherItemsBrowseControllerUpdate,
  ): OtherItemsBrowseControllerResult;
};

const DEFAULT_TITLE = "Not loaded by Tool Belts";

function singleValue(values: ActionValues, key: string): string | undefined {
  if (!Object.hasOwn(values, key)) return undefined;
  const list = values[key];
  if (!Array.isArray(list) || list.length !== 1) return undefined;
  const value = list[0];
  return typeof value === "string" ? value : undefined;
}

function isBrowseKind(value: string): value is OtherItemsBrowseKind {
  return value === "any" || value === "skill" || value === "tool";
}

function isBrowseSize(value: string): value is OtherItemsBrowseSize {
  return value === "any" || value === "known" || value === "unknown";
}

function normalizeNavigation(
  navigation: OtherItemsReportNavigation = {},
): Required<OtherItemsReportNavigation> {
  return {
    kind: navigation.kind ?? "any",
    size: navigation.size ?? "any",
    expanded: navigation.expanded ?? false,
  };
}

function countVisibleItems(
  items: readonly OtherItem[],
  state: Required<OtherItemsReportNavigation>,
): number {
  let count = 0;
  for (const item of items) {
    const kindMatch = state.kind === "any" || item.kind === state.kind;
    const sizeMatch =
      state.size === "any" ||
      (state.size === "known" ? item.tokens !== null : item.tokens === null);
    if (kindMatch && sizeMatch) count += 1;
  }
  return count;
}

function itemWord(count: number): string {
  return count === 1 ? "item" : "items";
}

function browseAnnouncement(
  filtered: OtherItemsReport,
  state: Required<OtherItemsReportNavigation>,
  totalCount: number | null,
  visibleCount: number | null,
  lostSupport: boolean,
): string {
  if (!filtered.supported || totalCount === null || visibleCount === null) {
    return lostSupport
      ? "Other item reporting is no longer supported."
      : "Other item reporting is not supported.";
  }
  if (totalCount === 0) {
    return "Showing 0 of 0 external items.";
  }
  if (!state.expanded) {
    return `Inventory details hidden. ${totalCount} external ${itemWord(totalCount)} in report.`;
  }
  if (visibleCount === 0) {
    return `Showing 0 of ${totalCount} external ${itemWord(totalCount)}. No items match these filters.`;
  }
  return `Showing ${visibleCount} of ${totalCount} external ${itemWord(totalCount)}.`;
}

/**
 * Read and validate form values emitted by otherItemsReportNavigationView.
 * Rejects missing, unknown, or repeated action/expanded/kind/size values.
 * Omitted kind/size values preserve the supplied current navigation state.
 */
export function readOtherItemsBrowseAction(
  values: ActionValues,
  current: OtherItemsReportNavigation = {},
): OtherItemsBrowseReadResult {
  const action = singleValue(values, "action");
  if (action !== BROWSE_OTHER_ITEMS_ACTION) {
    return {
      ok: false,
      reason: "invalid-action",
      message: "Could not update external inventory view: invalid action.",
    };
  }

  const expandedRaw = singleValue(values, "expanded");
  if (expandedRaw !== "true" && expandedRaw !== "false") {
    return {
      ok: false,
      reason: "invalid-expanded",
      message:
        "Could not update external inventory view: invalid expanded state.",
    };
  }

  const fallback = normalizeNavigation(current);

  let kind: OtherItemsBrowseKind = fallback.kind;
  if (Object.hasOwn(values, "kind")) {
    const kindRaw = singleValue(values, "kind");
    if (kindRaw === undefined || !isBrowseKind(kindRaw)) {
      return {
        ok: false,
        reason: "invalid-kind",
        message: "Could not update external inventory view: invalid kind.",
      };
    }
    kind = kindRaw;
  }

  let size: OtherItemsBrowseSize = fallback.size;
  if (Object.hasOwn(values, "size")) {
    const sizeRaw = singleValue(values, "size");
    if (sizeRaw === undefined || !isBrowseSize(sizeRaw)) {
      return {
        ok: false,
        reason: "invalid-size",
        message: "Could not update external inventory view: invalid size.",
      };
    }
    size = sizeRaw;
  }

  return {
    ok: true,
    navigation: {
      kind,
      size,
      expanded: expandedRaw === "true",
    },
  };
}

/**
 * In-memory controller for browsing the other-items report without mutating
 * Tool Belts load scores, warnings, or loaded/retained rows.
 */
export function createOtherItemsBrowseController(
  initial: OtherItemsBrowseControllerInput,
): OtherItemsBrowseController {
  let report: OtherItemsReport = initial.report;
  let snapshot: LoadedSnapshot = initial.snapshot;
  let navigation: Required<OtherItemsReportNavigation> = normalizeNavigation(
    initial.navigation,
  );
  const title = initial.title ?? DEFAULT_TITLE;
  let wasSupported = report.supported;

  function renderResult(
    accepted: boolean,
    reason?: OtherItemsBrowseRejectionReason,
    announcementOverride?: string,
    lostSupport = false,
  ): OtherItemsBrowseControllerResult {
    const filtered = filterOtherItems(report, snapshot);
    const totalCount = filtered.supported ? filtered.items.length : null;
    const visibleCount = filtered.supported
      ? countVisibleItems(filtered.items, navigation)
      : null;
    const rendered = otherItemsReportNavigationView(
      report,
      snapshot,
      navigation,
    );
    const announcement =
      announcementOverride ??
      browseAnnouncement(
        filtered,
        navigation,
        totalCount,
        visibleCount,
        lostSupport,
      );
    const view: PickerView = {
      title,
      body: rendered.body,
      announcement,
    };
    const result: OtherItemsBrowseControllerResult = {
      accepted,
      navigation: { ...navigation },
      visibleCount,
      totalCount,
      view,
    };
    if (reason !== undefined) {
      result.reason = reason;
    }
    return result;
  }

  return {
    current(): OtherItemsBrowseControllerResult {
      return renderResult(true);
    },

    handle(values: ActionValues): OtherItemsBrowseControllerResult {
      const parsed = readOtherItemsBrowseAction(values, navigation);
      if (!parsed.ok) {
        return renderResult(false, parsed.reason, parsed.message);
      }

      if (!report.supported) {
        return renderResult(
          false,
          "reporting-unsupported",
          "Other item reporting is not supported.",
        );
      }

      navigation = parsed.navigation;
      return renderResult(true);
    },

    update(
      input: OtherItemsBrowseControllerUpdate,
    ): OtherItemsBrowseControllerResult {
      if (input.report !== undefined) {
        report = input.report;
      }
      if (input.snapshot !== undefined) {
        snapshot = input.snapshot;
      }
      const lostSupport = wasSupported && !report.supported;
      wasSupported = report.supported;
      return renderResult(true, undefined, undefined, lostSupport);
    },
  };
}

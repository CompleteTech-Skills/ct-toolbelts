import {
  filterOtherItems,
  type OtherItemsReport,
} from "./other-usage-summary.ts";
import { summarizeOtherItems, type OtherItemsSummary } from "./other-items.ts";
import type { LoadedSnapshot } from "./loaded-items.ts";
import type { PickerView } from "./picker-view.ts";

function summaryText(summary: OtherItemsSummary): string {
  if (summary.count === 0) return "none reported";
  const count = `${summary.count} ${summary.count === 1 ? "item" : "items"}`;
  const unknown = `${summary.unknownSizes} ${summary.unknownSizes === 1 ? "item" : "items"} of unknown size`;
  if (summary.unknownSizes === summary.count) {
    return `${count}, size not known`;
  }
  const known = `about ${summary.knownTokens} tokens`;
  return summary.unknownSizes === 0
    ? `${count}, ${known}`
    : `${count}, ${known}, plus ${unknown}`;
}

function filteredSummary(
  report: OtherItemsReport,
  snapshot: LoadedSnapshot,
): OtherItemsSummary | null {
  const filtered = filterOtherItems(report, snapshot);
  return filtered.supported ? summarizeOtherItems(filtered.items) : null;
}

export function announceOtherItemsChange(
  previous: OtherItemsReport | undefined,
  current: OtherItemsReport,
  previousSnapshot: LoadedSnapshot,
  currentSnapshot: LoadedSnapshot,
): string | null {
  if (previous === undefined) return null;

  if (previous.supported !== current.supported) {
    if (current.supported) {
      const summary = filteredSummary(current, currentSnapshot);
      return `Other items are now reported: ${summaryText(summary as OtherItemsSummary)}.`;
    }
    return "Other item reporting is no longer supported.";
  }
  if (!current.supported || !previous.supported) return null;

  const before = filteredSummary(previous, previousSnapshot);
  const after = filteredSummary(current, currentSnapshot);
  if (
    before === null ||
    after === null ||
    (before.count === after.count &&
      before.knownTokens === after.knownTokens &&
      before.unknownSizes === after.unknownSizes)
  ) {
    return null;
  }

  const changes: string[] = [];
  if (before.count !== after.count) {
    changes.push(
      `${before.count} ${before.count === 1 ? "item" : "items"} to ${after.count} ${after.count === 1 ? "item" : "items"}`,
    );
  }
  if (before.knownTokens !== after.knownTokens) {
    changes.push(
      `about ${before.knownTokens} tokens to about ${after.knownTokens} tokens`,
    );
  }
  if (before.unknownSizes !== after.unknownSizes) {
    changes.push(
      `${before.unknownSizes} to ${after.unknownSizes} ${after.unknownSizes === 1 ? "item" : "items"} of unknown size`,
    );
  }
  return `Other items changed: ${changes.join(", and ")}.`;
}

export function appendOtherItemsAnnouncement(
  view: PickerView,
  previous: OtherItemsReport | undefined,
  current: OtherItemsReport,
  previousSnapshot: LoadedSnapshot,
  currentSnapshot: LoadedSnapshot,
): PickerView {
  const change = announceOtherItemsChange(
    previous,
    current,
    previousSnapshot,
    currentSnapshot,
  );
  if (change === null) return view;
  return {
    ...view,
    announcement:
      view.announcement === null ? change : `${view.announcement} ${change}`,
  };
}

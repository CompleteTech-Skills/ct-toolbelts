import {
  filterOtherItems,
  loadedItemsWithOtherView,
} from "./other-usage-summary.ts";
import type { LoadedSnapshot } from "./loaded-items.ts";
import { el, type PickerView } from "./picker-view.ts";
import type { OtherItemsReport } from "./other-items.ts";

function itemCount(
  count: number,
  singular: string,
  plural = `${singular}s`,
): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function comparisonLine(
  report: OtherItemsReport,
  snapshot: LoadedSnapshot,
): string {
  if (!report.supported) {
    return "Size comparison unavailable because this agent does not report external items.";
  }

  let largest: number | undefined;
  for (const row of snapshot.loaded) {
    if (!Number.isFinite(row.tokens) || row.tokens < 0) {
      throw new RangeError(
        `Token count must be a finite non-negative number: ${row.tokens}`,
      );
    }
    if (largest === undefined || row.tokens > largest) largest = row.tokens;
  }
  if (largest === undefined) {
    return "No active loaded items to compare with external sizes.";
  }

  let above = 0;
  let equal = 0;
  let below = 0;
  let unknown = 0;
  for (const item of report.items) {
    if (item.tokens === null) {
      unknown += 1;
    } else if (item.tokens > largest) {
      above += 1;
    } else if (item.tokens === largest) {
      equal += 1;
    } else {
      below += 1;
    }
  }

  const knownTotal = above + equal + below;
  const unknownText = itemCount(
    unknown,
    "item of unknown size",
    "items of unknown size",
  );
  return `Largest active item is about ${largest} tokens. External inventory: ${itemCount(knownTotal, "known item", "known items")}; ${above} above, ${equal} equal to, and ${below} below; plus ${unknownText}.`;
}

/** Adds a read-only external size comparison beside the current loaded inventory. */
export function loadedItemsWithSizeBoundaries(
  snapshot: LoadedSnapshot,
  report: OtherItemsReport,
): PickerView {
  const filtered = filterOtherItems(report, snapshot);
  const view = loadedItemsWithOtherView(snapshot, report);
  const line = comparisonLine(filtered, snapshot);
  return {
    title: view.title,
    body: [
      ...view.body,
      el("p", { "aria-label": "External size comparison" }, line),
    ],
    announcement: view.announcement,
  };
}

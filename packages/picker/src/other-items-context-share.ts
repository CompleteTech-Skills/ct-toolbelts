import {
  otherItemsSection,
  summarizeOtherItems,
  type OtherItemsReport,
} from "./other-items.ts";
import { filterOtherItems } from "./other-usage-summary.ts";
import type { LoadedSnapshot } from "./loaded-items.ts";
import { el, type ViewElement } from "./picker-view.ts";

function formatPercent(value: number): string {
  return `${value.toLocaleString("en-US", { maximumFractionDigits: 1 })}%`;
}

function formatEstimate(
  count: number,
  unknownSizes: number,
  share: number,
): string {
  if (count > 0 && unknownSizes === count) {
    return "Estimated share of the reported total window: not known because no item sizes were reported.";
  }

  const formatted = formatPercent(share);
  const isTinyPositive = share > 0 && formatted === "0%";

  if (unknownSizes > 0) {
    if (isTinyPositive) {
      return "Known sizes alone occupy less than 0.1% of the reported total window; the total share may be higher because some item sizes are unknown.";
    }
    if (share === 0) {
      return "Known sizes alone occupy 0% of the reported total window; the total share may be higher because some item sizes are unknown.";
    }
    return `At least about ${formatted} of the reported total window is occupied by these items, based on known sizes.`;
  }

  if (isTinyPositive) {
    return "Estimated share of the reported total window: less than 0.1%.";
  }

  return `Estimated share of the reported total window: about ${formatted}.`;
}

/** Shows the filtered outside inventory against the supplied total context window. */
export function otherItemsContextShareSection(
  report: OtherItemsReport,
  snapshot: LoadedSnapshot,
  totalWindow: number | null,
): ViewElement {
  if (
    totalWindow !== null &&
    (!Number.isFinite(totalWindow) || totalWindow < 0)
  ) {
    throw new RangeError(
      "Total window must be a finite non-negative number or null",
    );
  }

  const filtered = filterOtherItems(report, snapshot);
  const section = otherItemsSection(filtered);
  if (!filtered.supported || totalWindow === null || totalWindow === 0) {
    return section;
  }

  const summary = summarizeOtherItems(filtered.items);
  const share = (summary.knownTokens / totalWindow) * 100;
  const estimate = formatEstimate(summary.count, summary.unknownSizes, share);

  return {
    ...section,
    children: [
      ...section.children,
      el("p", {}, estimate),
      el(
        "p",
        {},
        "This compares estimated item sizes with the total context window. The total window differs from free space used for load scoring.",
      ),
    ],
  };
}

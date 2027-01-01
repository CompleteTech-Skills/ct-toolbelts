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
  const estimate =
    summary.unknownSizes > 0
      ? `At least about ${formatPercent(share)} of the reported total window is occupied by these items, based on known sizes.`
      : `Estimated share of the reported total window: about ${formatPercent(share)}.`;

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

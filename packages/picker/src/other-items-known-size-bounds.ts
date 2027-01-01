import { loadedItemsView, type LoadedSnapshot } from "./loaded-items.ts";
import type { OtherItemsReport } from "./other-items.ts";
import {
  rankOtherItemSizes,
  type OtherItemsSizeRankRange,
} from "./other-items-size-rank-range.ts";
import { filterOtherItems } from "./other-usage-summary.ts";
import { el, type PickerView, type ViewElement } from "./picker-view.ts";

/** Positions refer to the filtered inventory, excluding active and retained items. */
export function otherItemsKnownSizeBounds(
  report: OtherItemsReport,
  snapshot: LoadedSnapshot,
): OtherItemsSizeRankRange {
  return rankOtherItemSizes(filterOtherItems(report, snapshot));
}

function rankExplanation(bounds: OtherItemsSizeRankRange): string {
  if (!bounds.supported) return `Size ranks unavailable (${bounds.reason}).`;
  if (bounds.knownItems.length === 0) {
    return bounds.unknownCount === 0
      ? "No items outside Tool Belts were reported."
      : "No sizes were reported, so these items have no rank.";
  }

  const order = "Largest estimates rank first. Equal estimates share a rank.";
  if (bounds.unknownCount === 0) return order;
  return `${order} Each range starts where the item ranks if all unknown sizes are smaller or equal. It ends where the item ranks if all are larger.`;
}

export function otherItemsKnownSizeBoundsSection(
  report: OtherItemsReport,
  snapshot: LoadedSnapshot,
): ViewElement {
  const bounds = otherItemsKnownSizeBounds(report, snapshot);
  const heading = "Size ranks for items outside Tool Belts";
  const children = [
    el("h2", {}, heading),
    el("p", {}, rankExplanation(bounds)),
  ];

  if (bounds.supported && bounds.knownItems.length > 0) {
    const count = bounds.knownItems.length;
    children.push(
      el(
        "ul",
        {},
        ...bounds.knownItems.map((item) => {
          const [first, last] = item.possibleRankRange;
          const unit = item.tokens === 1 ? "token" : "tokens";
          const range =
            first === last
              ? ""
              : ` known ${count === 1 ? "size" : "sizes"}. Possible rank ${first} to ${last}`;
          return el(
            "li",
            {},
            `${item.kind} ${item.name} (entry ${item.position}) — ${item.tokens} estimated ${unit}. Rank ${item.knownRank} of ${count}${range}.`,
          );
        }),
      ),
    );
  }
  if (bounds.supported && bounds.unknownCount > 0) {
    children.push(
      el(
        "ul",
        {},
        ...bounds.unknownItems.map((item) =>
          el(
            "li",
            {},
            `${item.kind} ${item.name} (entry ${item.position}) — size unknown.`,
          ),
        ),
      ),
    );
  }
  children.push(
    el(
      "p",
      {},
      "These items do not change the load score. Tool Belts cannot unload them.",
    ),
  );
  return el("section", { "aria-label": heading }, ...children);
}

/** Show the ranked inventory once, leaving the loaded view intact when absent. */
export function loadedItemsWithKnownSizeBounds(
  snapshot: LoadedSnapshot,
  report?: OtherItemsReport,
  notice?: string,
): PickerView {
  const base = loadedItemsView(snapshot, notice);
  if (report === undefined) return base;
  const section = otherItemsKnownSizeBoundsSection(report, snapshot);
  return { ...base, body: [...base.body, section] };
}

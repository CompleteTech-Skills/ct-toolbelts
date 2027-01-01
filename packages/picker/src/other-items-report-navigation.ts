import { actionForm, el, type ViewElement } from "./picker-view.ts";
import {
  filterOtherItems,
  type OtherItemsReport,
} from "./other-usage-summary.ts";
import type { LoadedSnapshot } from "./loaded-items.ts";
import {
  otherItemsSection,
  summarizeOtherItems,
  type OtherItem,
  type OtherItemsSummary,
} from "./other-items.ts";

export type OtherItemsBrowseKind = "any" | "skill" | "tool";
export type OtherItemsBrowseSize = "any" | "known" | "unknown";

export type OtherItemsReportNavigation = {
  kind?: OtherItemsBrowseKind;
  size?: OtherItemsBrowseSize;
  expanded?: boolean;
};

export const BROWSE_OTHER_ITEMS_ACTION = "browse-other-items";

function selected(value: string, current: string): { selected?: true } {
  return value === current ? { selected: true } : {};
}

function browseControls(
  state: Required<OtherItemsReportNavigation>,
): ViewElement {
  return actionForm(
    BROWSE_OTHER_ITEMS_ACTION,
    { expanded: "true" },
    el(
      "label",
      {},
      "Kind ",
      el(
        "select",
        { name: "kind" },
        el("option", { value: "any", ...selected("any", state.kind) }, "Any"),
        el(
          "option",
          { value: "skill", ...selected("skill", state.kind) },
          "Skill",
        ),
        el(
          "option",
          { value: "tool", ...selected("tool", state.kind) },
          "Tool",
        ),
      ),
    ),
    el(
      "label",
      {},
      "Size ",
      el(
        "select",
        { name: "size" },
        el(
          "option",
          { value: "any", ...selected("any", state.size) },
          "Any size",
        ),
        el(
          "option",
          { value: "known", ...selected("known", state.size) },
          "Known size",
        ),
        el(
          "option",
          { value: "unknown", ...selected("unknown", state.size) },
          "Unknown size",
        ),
      ),
    ),
    el("button", { type: "submit" }, "Browse"),
  );
}

function expandControl(expanded: boolean): ViewElement {
  return actionForm(
    BROWSE_OTHER_ITEMS_ACTION,
    { expanded: expanded ? "false" : "true" },
    el(
      "button",
      { type: "submit" },
      expanded ? "Hide inventory details" : "Show inventory details",
    ),
  );
}

function filterItems(
  items: readonly OtherItem[],
  state: Required<OtherItemsReportNavigation>,
): OtherItem[] {
  return items.filter(
    (item) =>
      (state.kind === "any" || item.kind === state.kind) &&
      (state.size === "any" ||
        (state.size === "known" ? item.tokens !== null : item.tokens === null)),
  );
}

function formatEstimate(summary: OtherItemsSummary): string {
  if (summary.unknownSizes === summary.count) {
    return "Size not known";
  }
  const unknownNote =
    summary.unknownSizes === 0
      ? ""
      : `, plus ${summary.unknownSizes} ${summary.unknownSizes === 1 ? "item" : "items"} of unknown size`;
  return `about ${summary.knownTokens} tokens (estimate)${unknownNote}`;
}

function sectionForBrowse(
  report: OtherItemsReport,
  state: Required<OtherItemsReportNavigation>,
): ViewElement {
  if (!report.supported || report.items.length === 0) {
    return otherItemsSection(report);
  }

  const items = filterItems(report.items, state);
  const summary = summarizeOtherItems(report.items);
  const estimate = formatEstimate(summary);
  const details: ViewElement[] = [expandControl(state.expanded)];
  if (state.expanded) {
    details.push(browseControls(state));
    if (items.length === 0) {
      details.push(el("p", {}, "No items match these filters."));
    } else {
      const filteredSummary = summarizeOtherItems(items);
      const filteredEstimate = formatEstimate(filteredSummary);
      details.push(
        el(
          "p",
          {},
          `Showing ${filteredSummary.count} ${filteredSummary.count === 1 ? "item" : "items"}. Filtered subtotal: ${filteredEstimate}`,
        ),
        el(
          "ul",
          {},
          ...items.map((item) => {
            const size =
              item.tokens === null
                ? "Size not known"
                : `about ${item.tokens} tokens (estimate)`;
            return el("li", {}, `${item.kind} ${item.name}: ${size}`);
          }),
        ),
      );
    }
  }

  const contextNote = el(
    "p",
    {},
    "These use context too. They do not change the load score, and Tool Belts cannot unload them.",
  );
  return el(
    "section",
    {},
    el("h2", {}, "Not loaded by Tool Belts"),
    el(
      "p",
      {},
      `Partial report, ${summary.count} ${summary.count === 1 ? "item" : "items"}: ${estimate}`,
    ),
    contextNote,
    ...details,
  );
}

export function otherItemsReportNavigationView(
  report: OtherItemsReport,
  snapshot: LoadedSnapshot,
  navigation: OtherItemsReportNavigation = {},
): { body: readonly ViewElement[] } {
  const state: Required<OtherItemsReportNavigation> = {
    kind: navigation.kind ?? "any",
    size: navigation.size ?? "any",
    expanded: navigation.expanded ?? false,
  };
  const filtered = filterOtherItems(report, snapshot);
  return { body: [sectionForBrowse(filtered, state)] };
}

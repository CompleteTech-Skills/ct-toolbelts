import {
  otherItemsSection,
  summarizeOtherItems,
  type OtherItemsReport,
  type OtherItemsSummary,
} from "./other-items.ts";
import { actionForm, el, type PickerView } from "./picker-view.ts";

export type OtherItemsSizeDisclosure = {
  readonly report: OtherItemsReport;
  readonly summary: OtherItemsSummary | null;
  readonly expanded: boolean;
  readonly view: PickerView;
};

export type OtherItemsSizeDisclosureAction = "expand" | "collapse";

const CONTEXT_NOTE =
  "These use context too. They do not change the load score, and Tool Belts cannot unload them.";

function summaryLine(summary: OtherItemsSummary): string {
  const count = `${summary.count} ${summary.count === 1 ? "item" : "items"}`;
  if (summary.unknownSizes === summary.count) {
    return `${count}: Size not known`;
  }
  const estimate = `about ${summary.knownTokens} tokens (estimate)`;
  if (summary.unknownSizes === 0) return `${count}: ${estimate}`;
  const missing = `${summary.unknownSizes} ${summary.unknownSizes === 1 ? "item" : "items"} of unknown size`;
  return `${count}: ${estimate}, plus ${missing}`;
}

function missingSizesLine(count: number): string {
  return `${count} ${count === 1 ? "size is" : "sizes are"} missing.`;
}

function disclosureView(
  report: OtherItemsReport,
  summary: OtherItemsSummary | null,
  expanded: boolean,
): PickerView {
  if (!report.supported || report.items.length === 0) {
    return {
      title: "Other items",
      body: [otherItemsSection(report)],
      announcement: null,
    };
  }

  const details = otherItemsSection(report);
  const detailChildren = details.children.slice(2, -1);
  const heading = "Not loaded by Tool Belts";
  return {
    title: "Other items",
    body: [
      el(
        "section",
        {},
        el("h2", {}, heading),
        el("p", {}, summaryLine(summary!)),
        ...(summary!.unknownSizes > 0
          ? [el("p", {}, missingSizesLine(summary!.unknownSizes))]
          : []),
        actionForm(
          "other-items-size-disclosure",
          { state: expanded ? "collapse" : "expand" },
          el(
            "button",
            { type: "submit", "aria-expanded": String(expanded) },
            expanded ? "Hide item breakdown" : "Show item breakdown",
          ),
        ),
        ...(expanded ? detailChildren : []),
        el("p", {}, CONTEXT_NOTE),
      ),
    ],
    announcement: expanded
      ? "Other item breakdown shown."
      : "Other item breakdown hidden.",
  };
}

/** Creates a local, read-only disclosure for items already outside Tool Belts. */
export function createOtherItemsSizeDisclosure(
  report: OtherItemsReport,
  expanded = false,
): OtherItemsSizeDisclosure {
  const summary = report.supported ? summarizeOtherItems(report.items) : null;
  return {
    report,
    summary,
    expanded: report.supported && report.items.length > 0 && expanded,
    view: disclosureView(
      report,
      summary,
      report.supported && report.items.length > 0 && expanded,
    ),
  };
}

export function toggleOtherItemsSizeDisclosure(
  current: OtherItemsSizeDisclosure,
  action: OtherItemsSizeDisclosureAction,
): OtherItemsSizeDisclosure {
  const expanded =
    current.report.supported &&
    current.report.items.length > 0 &&
    action === "expand";
  return {
    report: current.report,
    summary: current.summary,
    expanded,
    view: disclosureView(current.report, current.summary, expanded),
  };
}

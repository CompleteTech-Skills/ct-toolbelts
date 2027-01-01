import type { LoadedSnapshot } from "./loaded-items.ts";
import type { OtherItem, OtherItemsReport } from "./other-items.ts";
import {
  filterOtherItems,
  loadedItemsWithOtherView,
} from "./other-usage-summary.ts";
import { el, type PickerView, type ViewElement } from "./picker-view.ts";

export type OtherItemsKindCoverage = {
  kind: OtherItem["kind"];
  totalCount: number;
  knownCount: number;
  knownTokens: number;
  unknownCount: number;
};

export type OtherItemsSizeCoverage =
  | {
      supported: false;
      reason: string;
    }
  | {
      supported: true;
      skills: OtherItemsKindCoverage;
      tools: OtherItemsKindCoverage;
      totalCount: number;
      knownCount: number;
      knownTokens: number;
      unknownCount: number;
    };

const SECTION_HEADING = "Size coverage for items not loaded by Tool Belts";
const READ_ONLY_NOTE =
  "Read-only estimate. These items do not change the load score, and Tool Belts cannot unload them.";

function entryCount(count: number): string {
  return count === 1 ? "1 entry" : `${count} entries`;
}

function emptyKindCoverage(kind: OtherItem["kind"]): OtherItemsKindCoverage {
  return {
    kind,
    totalCount: 0,
    knownCount: 0,
    knownTokens: 0,
    unknownCount: 0,
  };
}

function addItem(target: OtherItemsKindCoverage, item: OtherItem): void {
  target.totalCount += 1;
  if (item.tokens === null) {
    target.unknownCount += 1;
  } else {
    target.knownCount += 1;
    target.knownTokens += item.tokens;
  }
}

/**
 * Counts known estimated tokens, measured entries, and missing measurements
 * per kind after excluding items attributed to Tool Belts.
 */
export function summarizeOtherItemsSizeCoverage(
  report: OtherItemsReport,
  snapshot: LoadedSnapshot,
): OtherItemsSizeCoverage {
  const filtered = filterOtherItems(report, snapshot);
  if (!filtered.supported) {
    return { supported: false, reason: filtered.reason };
  }

  const skills = emptyKindCoverage("skill");
  const tools = emptyKindCoverage("tool");
  for (const item of filtered.items) {
    if (item.kind === "skill") addItem(skills, item);
    else addItem(tools, item);
  }

  return {
    supported: true,
    skills,
    tools,
    totalCount: skills.totalCount + tools.totalCount,
    knownCount: skills.knownCount + tools.knownCount,
    knownTokens: skills.knownTokens + tools.knownTokens,
    unknownCount: skills.unknownCount + tools.unknownCount,
  };
}

function formatKindCoverage(coverage: OtherItemsKindCoverage): string {
  const label = coverage.kind === "skill" ? "Skills" : "Tools";
  if (coverage.totalCount === 0) {
    return `${label}: none reported (0 entries)`;
  }
  if (coverage.knownCount === 0) {
    return `${label}: size not known (0 entries measured; ${entryCount(coverage.unknownCount)} without size)`;
  }
  return `${label}: about ${coverage.knownTokens} tokens (estimate) from ${entryCount(coverage.knownCount)}; ${entryCount(coverage.unknownCount)} without size`;
}

function formatOverview(
  coverage: Extract<OtherItemsSizeCoverage, { supported: true }>,
): string {
  if (coverage.totalCount === 0) {
    return "None reported after excluding items loaded by Tool Belts.";
  }
  if (coverage.knownCount === 0) {
    return `Size not known for all ${entryCount(coverage.unknownCount)}.`;
  }
  if (coverage.unknownCount === 0) {
    return `Estimated sizes reported for all ${entryCount(coverage.knownCount)}: about ${coverage.knownTokens} tokens (estimate).`;
  }
  return `Partial reporting: about ${coverage.knownTokens} tokens (estimate) from ${entryCount(coverage.knownCount)}; ${entryCount(coverage.unknownCount)} without size.`;
}

/** Renders a read-only size coverage breakdown by skill and tool. */
export function otherItemsSizeCoverageSection(
  report: OtherItemsReport,
  snapshot: LoadedSnapshot,
): ViewElement {
  const coverage = summarizeOtherItemsSizeCoverage(report, snapshot);
  if (!coverage.supported) {
    return el(
      "section",
      { "aria-label": "External item size coverage" },
      el("h2", {}, SECTION_HEADING),
      el(
        "p",
        {},
        `Size coverage unavailable: this agent does not report them (${coverage.reason}).`,
      ),
      el("p", {}, READ_ONLY_NOTE),
    );
  }

  return el(
    "section",
    { "aria-label": "External item size coverage" },
    el("h2", {}, SECTION_HEADING),
    el("p", {}, formatOverview(coverage)),
    el(
      "ul",
      {},
      el("li", {}, formatKindCoverage(coverage.skills)),
      el("li", {}, formatKindCoverage(coverage.tools)),
    ),
    el("p", {}, READ_ONLY_NOTE),
  );
}

/** Adds the read-only size coverage breakdown to the loaded items view. */
export function loadedItemsWithSizeCoverage(
  snapshot: LoadedSnapshot,
  report: OtherItemsReport,
  notice?: string,
): PickerView {
  const base = loadedItemsWithOtherView(snapshot, report, notice);
  const section = otherItemsSizeCoverageSection(report, snapshot);
  return {
    title: base.title,
    body: [...base.body, section],
    announcement: base.announcement,
  };
}

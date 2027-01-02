import type { LoadedSnapshot } from "./loaded-items.ts";
import {
  withoutLoaded,
  type OtherItem,
  type OtherItemsReport,
  type OtherItemsSummary,
} from "./other-items.ts";
import { summarizeOtherItemsByKind } from "./other-items-kind-summary.ts";
import {
  summarizeOtherItemsSizeCoverage,
  type OtherItemsKindCoverage,
} from "./other-items-size-coverage.ts";
import { loadedItemsWithOtherView } from "./other-usage-summary.ts";
import {
  el,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export type KindSizeUncertaintyStatus =
  "empty" | "complete" | "partial" | "all-unknown" | "measured-zero";

export type KindSizeUncertainty = {
  readonly kind: OtherItem["kind"] | "all";
  readonly status: KindSizeUncertaintyStatus;
  readonly totalCount: number;
  readonly knownCount: number;
  readonly knownTokens: number;
  readonly unknownCount: number;
  readonly incomplete: boolean;
  readonly line: string;
};

export type OtherItemsKindSizeUncertainty =
  | {
      readonly supported: false;
      readonly reason: string;
      readonly announcement: string;
    }
  | {
      readonly supported: true;
      readonly skills: KindSizeUncertainty;
      readonly tools: KindSizeUncertainty;
      readonly total: KindSizeUncertainty;
      readonly incompleteKinds: readonly OtherItem["kind"][];
      readonly announcement: string;
    };

export type KindUncertaintyDelta = {
  readonly before: KindSizeUncertainty;
  readonly after: KindSizeUncertainty;
  readonly totalCountDelta: number;
  readonly knownCountDelta: number;
  readonly knownTokensDelta: number;
  readonly unknownCountDelta: number;
};

export type OtherItemsKindUncertaintyComparison =
  | {
      readonly status: "unavailable";
      readonly previousSupported: boolean;
      readonly currentSupported: boolean;
      readonly reason: string;
      readonly announcement: string;
    }
  | {
      readonly status: "available";
      readonly overallCountConstant: boolean;
      readonly overallKnownTokensConstant: boolean;
      readonly overallUnknownCountConstant: boolean;
      readonly missingSizesMovedBetweenKinds: boolean;
      readonly direction: "skills-to-tools" | "tools-to-skills" | "none";
      readonly skills: KindUncertaintyDelta;
      readonly tools: KindUncertaintyDelta;
      readonly total: KindUncertaintyDelta;
      readonly summaryText: string;
      readonly announcement: string;
    };

const SECTION_HEADING = "External inventory size uncertainty by kind";
const COMPARISON_HEADING = "Changes in missing sizes between skills and tools";
const CONTEXT_NOTE =
  "These items are not loaded by Tool Belts. They do not change the load score, and Tool Belts cannot unload them.";

function formatItemCount(count: number): string {
  return count === 1 ? "1 item" : `${count} items`;
}

function formatUnknownCount(count: number): string {
  return count === 1 ? "1 unknown size" : `${count} unknown sizes`;
}

function formatSigned(value: number): string {
  const normalized = normalizeEstimate(value);
  return normalized > 0 ? `+${normalized}` : String(normalized);
}

function normalizeEstimate(value: number): number {
  return value === 0 ? 0 : Number(value.toPrecision(12));
}

function estimateDelta(before: number, after: number): number {
  const delta = after - before;
  const roundoff =
    Number.EPSILON * Math.max(1, Math.abs(before), Math.abs(after)) * 8;
  return Math.abs(delta) <= roundoff ? 0 : normalizeEstimate(delta);
}

function managedItems(
  snapshot: LoadedSnapshot,
): Array<{ kind: "skill" | "tool"; name: string }> {
  const items: Array<{ kind: "skill" | "tool"; name: string }> = [];
  for (const row of snapshot.loaded) {
    items.push({ kind: row.kind, name: row.name });
  }
  for (const row of snapshot.staying) {
    items.push({ kind: row.kind, name: row.name });
  }
  return items;
}

function classifyStatus(
  totalCount: number,
  knownCount: number,
  knownTokens: number,
  unknownCount: number,
): KindSizeUncertaintyStatus {
  if (totalCount === 0) return "empty";
  if (knownCount === 0 && unknownCount > 0) return "all-unknown";
  if (unknownCount > 0) return "partial";
  if (knownTokens === 0) return "measured-zero";
  return "complete";
}

function kindLabel(kind: OtherItem["kind"] | "all"): string {
  if (kind === "skill") return "Skills";
  if (kind === "tool") return "Tools";
  return "Total";
}

function formatUncertaintyLine(
  kind: OtherItem["kind"] | "all",
  status: KindSizeUncertaintyStatus,
  knownCount: number,
  knownTokens: number,
  unknownCount: number,
): string {
  const label = kindLabel(kind);
  switch (status) {
    case "empty":
      return `${label}: none reported (0 items)`;
    case "all-unknown":
      return `${label}: size not known (0 items measured; ${formatUnknownCount(unknownCount)})`;
    case "measured-zero":
      return `${label}: measured 0 tokens (estimate) from ${formatItemCount(knownCount)}; 0 unknown sizes`;
    case "partial":
      return `${label}: about ${knownTokens} tokens (estimate) from ${formatItemCount(knownCount)}; ${formatUnknownCount(unknownCount)}`;
    case "complete":
      return `${label}: about ${knownTokens} tokens (estimate) from ${formatItemCount(knownCount)}; 0 unknown sizes`;
  }
}

function buildUncertainty(
  kind: OtherItem["kind"] | "all",
  summary: OtherItemsSummary,
  coverage: Pick<
    OtherItemsKindCoverage,
    "totalCount" | "knownCount" | "knownTokens" | "unknownCount"
  >,
): KindSizeUncertainty {
  const totalCount = coverage.totalCount;
  const knownCount = coverage.knownCount;
  const knownTokens = summary.knownTokens;
  const unknownCount = summary.unknownSizes;
  const status = classifyStatus(
    totalCount,
    knownCount,
    knownTokens,
    unknownCount,
  );
  return {
    kind,
    status,
    totalCount,
    knownCount,
    knownTokens,
    unknownCount,
    incomplete: unknownCount > 0,
    line: formatUncertaintyLine(
      kind,
      status,
      knownCount,
      knownTokens,
      unknownCount,
    ),
  };
}

function describeCompleteSubtotal(entry: KindSizeUncertainty): string {
  const name = entry.kind === "skill" ? "skills" : "tools";
  if (entry.status === "empty") return `${name} is empty`;
  if (entry.status === "measured-zero") {
    return `${name} is complete at measured zero (0 tokens)`;
  }
  return `${name} is complete at about ${entry.knownTokens} tokens (estimate)`;
}

function buildAnnouncement(
  skills: KindSizeUncertainty,
  tools: KindSizeUncertainty,
  total: KindSizeUncertainty,
): string {
  if (total.status === "empty") {
    return "No external items reported outside Tool Belts.";
  }
  if (skills.incomplete && tools.incomplete) {
    if (total.status === "all-unknown") {
      return `Incomplete external subtotals: skills (${formatUnknownCount(skills.unknownCount)}) and tools (${formatUnknownCount(tools.unknownCount)}) are entirely unknown.`;
    }
    return `Incomplete external subtotals: skills (${formatUnknownCount(skills.unknownCount)}) and tools (${formatUnknownCount(tools.unknownCount)}); total known is about ${total.knownTokens} tokens (estimate).`;
  }
  if (skills.incomplete) {
    return `Incomplete external subtotal: skills (${formatUnknownCount(skills.unknownCount)}); ${describeCompleteSubtotal(tools)}.`;
  }
  if (tools.incomplete) {
    return `Incomplete external subtotal: tools (${formatUnknownCount(tools.unknownCount)}); ${describeCompleteSubtotal(skills)}.`;
  }
  return `External subtotals are complete: ${describeCompleteSubtotal(skills)}; ${describeCompleteSubtotal(tools)}.`;
}

/**
 * Removes managed Tool Belts items with `withoutLoaded`, then composes
 * `summarizeOtherItemsByKind` and `summarizeOtherItemsSizeCoverage` to show
 * known subtotals and missing counts by kind.
 */
export function summarizeKindSizeUncertainty(
  report: OtherItemsReport,
  snapshot: LoadedSnapshot,
): OtherItemsKindSizeUncertainty {
  const filtered = withoutLoaded(report, managedItems(snapshot));
  if (!filtered.supported) {
    return {
      supported: false,
      reason: filtered.reason,
      announcement: `External inventory unavailable: ${filtered.reason}.`,
    };
  }

  const emptySnapshot: LoadedSnapshot = {
    loaded: [],
    staying: [],
    warning: snapshot.warning,
  };
  const byKind = summarizeOtherItemsByKind(filtered, emptySnapshot);
  const coverage = summarizeOtherItemsSizeCoverage(filtered, emptySnapshot);

  if (!byKind.supported) {
    return {
      supported: false,
      reason: byKind.reason,
      announcement: `External inventory unavailable: ${byKind.reason}.`,
    };
  }
  if (!coverage.supported) {
    return {
      supported: false,
      reason: coverage.reason,
      announcement: `External inventory unavailable: ${coverage.reason}.`,
    };
  }

  const skills = buildUncertainty("skill", byKind.skills, coverage.skills);
  const tools = buildUncertainty("tool", byKind.tools, coverage.tools);
  const total = buildUncertainty("all", byKind.total, coverage);

  const incompleteKinds: OtherItem["kind"][] = [];
  if (skills.incomplete) incompleteKinds.push("skill");
  if (tools.incomplete) incompleteKinds.push("tool");

  return {
    supported: true,
    skills,
    tools,
    total,
    incompleteKinds,
    announcement: buildAnnouncement(skills, tools, total),
  };
}

function buildDelta(
  before: KindSizeUncertainty,
  after: KindSizeUncertainty,
): KindUncertaintyDelta {
  return {
    before,
    after,
    totalCountDelta: after.totalCount - before.totalCount,
    knownCountDelta: after.knownCount - before.knownCount,
    knownTokensDelta: estimateDelta(before.knownTokens, after.knownTokens),
    unknownCountDelta: after.unknownCount - before.unknownCount,
  };
}

/**
 * Compares two successive reports to detect when overall count and known total
 * remain constant while unknown sizes move between skills and tools.
 */
export function compareKindSizeUncertainty(
  previousReport: OtherItemsReport,
  previousSnapshot: LoadedSnapshot,
  currentReport: OtherItemsReport,
  currentSnapshot: LoadedSnapshot,
): OtherItemsKindUncertaintyComparison {
  const before = summarizeKindSizeUncertainty(previousReport, previousSnapshot);
  const after = summarizeKindSizeUncertainty(currentReport, currentSnapshot);

  if (!before.supported || !after.supported) {
    const reason = !after.supported
      ? after.reason
      : !before.supported
        ? before.reason
        : "unknown reason";
    return {
      status: "unavailable",
      previousSupported: before.supported,
      currentSupported: after.supported,
      reason,
      announcement: `Comparison unavailable: ${reason}.`,
    };
  }

  const skills = buildDelta(before.skills, after.skills);
  const tools = buildDelta(before.tools, after.tools);
  const total = buildDelta(before.total, after.total);

  const overallCountConstant = total.totalCountDelta === 0;
  const overallKnownTokensConstant = total.knownTokensDelta === 0;
  const overallUnknownCountConstant = total.unknownCountDelta === 0;
  const missingSizesMovedBetweenKinds =
    overallCountConstant &&
    overallKnownTokensConstant &&
    overallUnknownCountConstant &&
    skills.unknownCountDelta !== 0 &&
    tools.unknownCountDelta !== 0 &&
    skills.unknownCountDelta === -tools.unknownCountDelta;

  const direction: "skills-to-tools" | "tools-to-skills" | "none" =
    missingSizesMovedBetweenKinds
      ? skills.unknownCountDelta < 0
        ? "skills-to-tools"
        : "tools-to-skills"
      : "none";

  let summaryText: string;
  if (missingSizesMovedBetweenKinds) {
    const moved = Math.abs(skills.unknownCountDelta);
    const directionText =
      direction === "skills-to-tools" ? "skills to tools" : "tools to skills";
    summaryText = `Overall count stayed at ${formatItemCount(after.total.totalCount)} and known total stayed at about ${after.total.knownTokens} tokens (estimate), while ${formatUnknownCount(moved)} moved from ${directionText}.`;
  } else if (
    after.total.status === "empty" &&
    before.total.status === "empty"
  ) {
    summaryText = "No external items reported in either snapshot.";
  } else {
    summaryText = `External inventory changed from ${formatItemCount(before.total.totalCount)} (about ${before.total.knownTokens} tokens, ${formatUnknownCount(before.total.unknownCount)}) to ${formatItemCount(after.total.totalCount)} (about ${after.total.knownTokens} tokens, ${formatUnknownCount(after.total.unknownCount)}).`;
  }

  const announcement = missingSizesMovedBetweenKinds
    ? `${summaryText} ${after.announcement}`
    : after.announcement;

  return {
    status: "available",
    overallCountConstant,
    overallKnownTokensConstant,
    overallUnknownCountConstant,
    missingSizesMovedBetweenKinds,
    direction,
    skills,
    tools,
    total,
    summaryText,
    announcement,
  };
}

/**
 * Renders a read-only section showing known subtotals and missing counts by
 * kind after excluding managed items. Never renders unload controls.
 */
export function otherItemsKindSizeUncertaintySection(
  report: OtherItemsReport,
  snapshot: LoadedSnapshot,
): ViewElement {
  const uncertainty = summarizeKindSizeUncertainty(report, snapshot);
  if (!uncertainty.supported) {
    return el(
      "section",
      { "aria-label": SECTION_HEADING },
      el("h2", {}, SECTION_HEADING),
      el(
        "p",
        {},
        `Size uncertainty unavailable: this agent does not report them (${uncertainty.reason}).`,
      ),
      el("p", {}, CONTEXT_NOTE),
    );
  }

  const overview =
    uncertainty.total.status === "empty"
      ? "None reported after excluding items loaded by Tool Belts."
      : uncertainty.total.line;

  return el(
    "section",
    { "aria-label": SECTION_HEADING },
    el("h2", {}, SECTION_HEADING),
    el("p", {}, overview),
    el(
      "ul",
      {},
      el("li", {}, uncertainty.skills.line),
      el("li", {}, uncertainty.tools.line),
    ),
    el("p", {}, CONTEXT_NOTE),
  );
}

/**
 * Renders a read-only comparison section highlighting missing sizes moving
 * between skills and tools. Never renders unload controls.
 */
export function otherItemsKindSizeUncertaintyComparisonSection(
  previousReport: OtherItemsReport,
  previousSnapshot: LoadedSnapshot,
  currentReport: OtherItemsReport,
  currentSnapshot: LoadedSnapshot,
): ViewElement {
  const comparison = compareKindSizeUncertainty(
    previousReport,
    previousSnapshot,
    currentReport,
    currentSnapshot,
  );
  if (comparison.status === "unavailable") {
    return el(
      "section",
      { "aria-label": COMPARISON_HEADING },
      el("h2", {}, COMPARISON_HEADING),
      el("p", {}, `Comparison unavailable: ${comparison.reason}.`),
      el("p", {}, CONTEXT_NOTE),
    );
  }

  const children: ViewNode[] = [
    el("h2", {}, COMPARISON_HEADING),
    el("p", {}, comparison.summaryText),
    el(
      "ul",
      {},
      el(
        "li",
        {},
        `Skills unknown sizes: ${comparison.skills.before.unknownCount} to ${comparison.skills.after.unknownCount} (${formatSigned(comparison.skills.unknownCountDelta)})`,
      ),
      el(
        "li",
        {},
        `Tools unknown sizes: ${comparison.tools.before.unknownCount} to ${comparison.tools.after.unknownCount} (${formatSigned(comparison.tools.unknownCountDelta)})`,
      ),
      el(
        "li",
        {},
        `Total known estimate: about ${comparison.total.before.knownTokens} to about ${comparison.total.after.knownTokens} tokens (${formatSigned(comparison.total.knownTokensDelta)})`,
      ),
    ),
    el("p", {}, CONTEXT_NOTE),
  ];

  return el("section", { "aria-label": COMPARISON_HEADING }, ...children);
}

/**
 * Composes the loaded items and outside inventory view with the read-only kind
 * size uncertainty section, keeping the load score unchanged and announcing
 * which subtotal remains incomplete.
 */
export function loadedItemsWithKindSizeUncertainty(
  snapshot: LoadedSnapshot,
  report: OtherItemsReport,
  notice?: string,
): PickerView {
  const base = loadedItemsWithOtherView(snapshot, report, notice);
  const uncertainty = summarizeKindSizeUncertainty(report, snapshot);
  const section = otherItemsKindSizeUncertaintySection(report, snapshot);
  const announcement =
    base.announcement === null
      ? uncertainty.announcement
      : `${base.announcement} ${uncertainty.announcement}`;
  return {
    title: base.title,
    body: [...base.body, section],
    announcement,
  };
}

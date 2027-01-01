import type { LoadedSnapshot } from "./loaded-items.ts";
import {
  summarizeOtherItems,
  type OtherItem,
  type OtherItemsReport,
  type OtherItemsSummary,
} from "./other-items.ts";
import { filterOtherItems } from "./other-usage-summary.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

export type KindSizeExchangeSnapshot = {
  readonly snapshot: LoadedSnapshot;
  readonly report: OtherItemsReport;
};

export type KindSubtotalComparison = {
  readonly before: OtherItemsSummary;
  readonly after: OtherItemsSummary;
  readonly countDelta: number;
  readonly knownTokensDelta: number;
  readonly unknownSizesDelta: number;
  readonly coverage: "complete" | "incomplete";
};

export type OtherItemsKindSizeExchange =
  | {
      readonly status: "unavailable";
      readonly previousSupported: boolean;
      readonly currentSupported: boolean;
      readonly reason: string;
      readonly previousReason: string | null;
      readonly currentReason: string | null;
    }
  | {
      readonly status: "available";
      readonly exchanged: boolean;
      readonly skills: KindSubtotalComparison;
      readonly tools: KindSubtotalComparison;
      readonly total: KindSubtotalComparison;
      readonly coverage: "complete" | "incomplete";
      readonly summaryText: string;
    };

const SECTION_HEADING = "Kind size exchange after refresh";
const CONTEXT_NOTE =
  "These items are not loaded by Tool Belts. They use context too, do not change the load score, and Tool Belts cannot unload them.";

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

function formatItemCount(count: number): string {
  return count === 1 ? "1 item" : `${count} items`;
}

function formatUnknownCount(count: number): string {
  return count === 1 ? "1 unknown size" : `${count} unknown sizes`;
}

function summarizeByKind(items: readonly OtherItem[]): {
  skills: OtherItemsSummary;
  tools: OtherItemsSummary;
  total: OtherItemsSummary;
} {
  const skillItems: OtherItem[] = [];
  const toolItems: OtherItem[] = [];
  for (const item of items) {
    if (item.kind === "skill") skillItems.push(item);
    else toolItems.push(item);
  }
  return {
    skills: summarizeOtherItems(skillItems),
    tools: summarizeOtherItems(toolItems),
    total: summarizeOtherItems(items),
  };
}

function matchedKindDeltas(
  before: readonly OtherItem[],
  after: readonly OtherItem[],
): { skills: number; tools: number } {
  const afterByIdentity = new Map<string, OtherItem[]>();
  for (const item of after) {
    const key = JSON.stringify([item.kind, item.name]);
    const matches = afterByIdentity.get(key) ?? [];
    matches.push(item);
    afterByIdentity.set(key, matches);
  }

  let skills = 0;
  let tools = 0;
  for (const item of before) {
    const matches = afterByIdentity.get(JSON.stringify([item.kind, item.name]));
    const match = matches?.shift();
    if (item.tokens === null || match?.tokens == null) continue;
    const delta = match.tokens - item.tokens;
    if (item.kind === "skill") skills += delta;
    else tools += delta;
  }
  return { skills: normalizeEstimate(skills), tools: normalizeEstimate(tools) };
}

function compareSummary(
  before: OtherItemsSummary,
  after: OtherItemsSummary,
): KindSubtotalComparison {
  return {
    before,
    after,
    countDelta: after.count - before.count,
    knownTokensDelta: estimateDelta(before.knownTokens, after.knownTokens),
    unknownSizesDelta: after.unknownSizes - before.unknownSizes,
    coverage:
      before.unknownSizes > 0 || after.unknownSizes > 0
        ? "incomplete"
        : "complete",
  };
}

function describeSummaryText(
  skills: KindSubtotalComparison,
  tools: KindSubtotalComparison,
  total: KindSubtotalComparison,
  exchanged: boolean,
  coverage: "complete" | "incomplete",
): string {
  const coverageSuffix =
    coverage === "incomplete" ? "; coverage is incomplete." : ".";
  const sizeLabel =
    coverage === "incomplete"
      ? "Total known estimated size"
      : "Total estimated size";

  if (exchanged) {
    const shifted = Math.abs(skills.knownTokensDelta);
    const direction =
      skills.knownTokensDelta < 0 ? "skills to tools" : "tools to skills";
    const tokenLabel =
      coverage === "incomplete" ? "known tokens" : "tokens (estimate)";
    return `${sizeLabel} stayed constant at about ${total.after.knownTokens} tokens (0 token net change), while ${shifted} ${tokenLabel} shifted from ${direction}${coverageSuffix}`;
  }

  if (total.before.count === 0 && total.after.count === 0) {
    return "No pre-existing items reported before or after the refresh.";
  }

  if (
    total.before.unknownSizes === total.before.count &&
    total.after.unknownSizes === total.after.count
  ) {
    return `Size not known for any reported pre-existing item (${formatItemCount(total.before.count)} to ${formatItemCount(total.after.count)})${coverageSuffix}`;
  }

  return `${sizeLabel} changed by ${formatSigned(total.knownTokensDelta)} tokens (from about ${total.before.knownTokens} to about ${total.after.knownTokens})${coverageSuffix}`;
}

function formatComparisonSide(summary: OtherItemsSummary): string {
  const countText = formatItemCount(summary.count);
  if (summary.count === 0) {
    return "0 items";
  }
  if (summary.unknownSizes === summary.count) {
    return `${countText}, size not known (${formatUnknownCount(summary.unknownSizes)})`;
  }
  const knownText = `about ${summary.knownTokens} tokens`;
  if (summary.unknownSizes > 0) {
    return `${countText}, ${knownText} + ${formatUnknownCount(summary.unknownSizes)}`;
  }
  return `${countText}, ${knownText}`;
}

function formatComparisonLine(
  label: "Skills" | "Tools" | "Total",
  comparison: KindSubtotalComparison,
): string {
  const allUnknown =
    comparison.before.count > 0 &&
    comparison.after.count > 0 &&
    comparison.before.unknownSizes === comparison.before.count &&
    comparison.after.unknownSizes === comparison.after.count;

  const deltas: string[] = [`count ${formatSigned(comparison.countDelta)}`];
  if (!allUnknown) {
    const knownLabel =
      comparison.coverage === "incomplete"
        ? `known size ${formatSigned(comparison.knownTokensDelta)} tokens`
        : `size ${formatSigned(comparison.knownTokensDelta)} tokens`;
    deltas.push(knownLabel);
  }
  if (comparison.coverage === "incomplete") {
    deltas.push(
      `unknown sizes ${formatSigned(comparison.unknownSizesDelta)} (incomplete coverage)`,
    );
  }

  return `${label}: ${formatComparisonSide(comparison.before)} to ${formatComparisonSide(comparison.after)} (${deltas.join(", ")})`;
}

/**
 * Compares skills and tools subtotals across a report refresh after applying
 * the existing loaded-item exclusion separately to each snapshot.
 */
export function compareOtherItemsKindSizeExchange(
  previous: KindSizeExchangeSnapshot,
  current: KindSizeExchangeSnapshot,
): OtherItemsKindSizeExchange {
  const previousFiltered = filterOtherItems(previous.report, previous.snapshot);
  const currentFiltered = filterOtherItems(current.report, current.snapshot);

  if (!previousFiltered.supported || !currentFiltered.supported) {
    const previousReason = previousFiltered.supported
      ? null
      : previousFiltered.reason;
    const currentReason = currentFiltered.supported
      ? null
      : currentFiltered.reason;
    return {
      status: "unavailable",
      previousSupported: previousFiltered.supported,
      currentSupported: currentFiltered.supported,
      reason: currentReason ?? previousReason ?? "unknown reason",
      previousReason,
      currentReason,
    };
  }

  const before = summarizeByKind(previousFiltered.items);
  const after = summarizeByKind(currentFiltered.items);

  const skills = compareSummary(before.skills, after.skills);
  const tools = compareSummary(before.tools, after.tools);
  const total = compareSummary(before.total, after.total);
  const matchedDeltas = matchedKindDeltas(
    previousFiltered.items,
    currentFiltered.items,
  );
  const coverage: "complete" | "incomplete" =
    total.coverage === "incomplete" ? "incomplete" : "complete";
  const matchedNetDelta = matchedDeltas.skills + matchedDeltas.tools;
  const matchedScale =
    Math.abs(matchedDeltas.skills) + Math.abs(matchedDeltas.tools);
  const exchanged =
    total.knownTokensDelta === 0 &&
    matchedScale > 0 &&
    Math.abs(matchedNetDelta) <=
      Number.EPSILON * Math.max(1, matchedScale) * 8 &&
    matchedDeltas.skills !== 0 &&
    matchedDeltas.tools !== 0 &&
    Math.sign(matchedDeltas.skills) !== Math.sign(matchedDeltas.tools) &&
    skills.knownTokensDelta === matchedDeltas.skills &&
    tools.knownTokensDelta === matchedDeltas.tools;

  return {
    status: "available",
    exchanged,
    skills,
    tools,
    total,
    coverage,
    summaryText: describeSummaryText(skills, tools, total, exchanged, coverage),
  };
}

/**
 * Renders a read-only other-items section explaining kind subtotal changes
 * across a report refresh. Never emits unload controls or modifies load score.
 */
export function otherItemsKindSizeExchangeSection(
  previous: KindSizeExchangeSnapshot,
  current: KindSizeExchangeSnapshot,
): ViewElement {
  const comparison = compareOtherItemsKindSizeExchange(previous, current);

  if (comparison.status === "unavailable") {
    let detail: string;
    if (comparison.previousSupported && !comparison.currentSupported) {
      detail = `Comparison unavailable: the refreshed report is unavailable (${comparison.currentReason}).`;
    } else if (!comparison.previousSupported && comparison.currentSupported) {
      detail = `Comparison unavailable: the previous report was unavailable (${comparison.previousReason}).`;
    } else {
      detail = `Comparison unavailable: neither report is available (previous: ${comparison.previousReason}; current: ${comparison.currentReason}).`;
    }
    return el(
      "section",
      { "aria-label": SECTION_HEADING },
      el("h2", {}, SECTION_HEADING),
      el("p", {}, detail),
      el(
        "p",
        {},
        "No size exchange is claimed because a report is unavailable.",
      ),
      el("p", {}, CONTEXT_NOTE),
    );
  }

  const children: ViewNode[] = [
    el("h2", {}, SECTION_HEADING),
    el("p", {}, comparison.summaryText),
    el(
      "ul",
      {},
      el("li", {}, formatComparisonLine("Skills", comparison.skills)),
      el("li", {}, formatComparisonLine("Tools", comparison.tools)),
      el("li", {}, formatComparisonLine("Total", comparison.total)),
    ),
  ];

  if (comparison.coverage === "incomplete") {
    children.push(
      el(
        "p",
        {},
        "Incomplete coverage: at least one reported item has an unknown size, so missing sizes are not treated as zero.",
      ),
    );
  }

  children.push(el("p", {}, CONTEXT_NOTE));

  return el("section", { "aria-label": SECTION_HEADING }, ...children);
}

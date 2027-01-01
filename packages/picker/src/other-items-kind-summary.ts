import type { LoadedSnapshot } from "./loaded-items.ts";
import {
  summarizeOtherItems,
  type OtherItem,
  type OtherItemsReport,
  type OtherItemsSummary,
} from "./other-items.ts";
import {
  filterOtherItems,
  loadedItemsWithOtherView,
} from "./other-usage-summary.ts";
import { el, type PickerView, type ViewElement } from "./picker-view.ts";

export type OtherItemsKindSummary =
  | {
      supported: false;
      reason: string;
    }
  | {
      supported: true;
      skills: OtherItemsSummary;
      tools: OtherItemsSummary;
      total: OtherItemsSummary;
    };

const SECTION_HEADING = "Outside usage by kind";
const CONTEXT_NOTE =
  "These use context too. They do not change the load score, and Tool Belts cannot unload them.";

function formatItemCount(count: number): string {
  return count === 1 ? "1 item" : `${count} items`;
}

function formatUnavailableCount(count: number): string {
  return count === 1 ? "1 size unavailable" : `${count} sizes unavailable`;
}

function formatKindLine(
  label: "Skills" | "Tools",
  summary: OtherItemsSummary,
): string {
  if (summary.count === 0) {
    return `${label}: none reported (0 items)`;
  }
  const countText = formatItemCount(summary.count);
  if (summary.unknownSizes === summary.count) {
    return `${label}: ${countText}: size not known (${formatUnavailableCount(summary.unknownSizes)})`;
  }
  const estimate = `about ${summary.knownTokens} tokens (estimate)`;
  if (summary.unknownSizes > 0) {
    return `${label}: ${countText}: ${estimate}, plus ${formatUnavailableCount(summary.unknownSizes)}`;
  }
  return `${label}: ${countText}: ${estimate}`;
}

function formatTotalLine(summary: OtherItemsSummary): string {
  const countText = formatItemCount(summary.count);
  if (summary.unknownSizes === summary.count) {
    return `${countText}: size not known (${formatUnavailableCount(summary.unknownSizes)})`;
  }
  const estimate = `about ${summary.knownTokens} tokens (estimate)`;
  if (summary.unknownSizes > 0) {
    return `${countText}: ${estimate}, plus ${formatUnavailableCount(summary.unknownSizes)}`;
  }
  return `${countText}: ${estimate}`;
}

/**
 * Filters outside items against the current Tool Belts snapshot, then groups
 * and summarizes skills and tools separately with `summarizeOtherItems`.
 */
export function summarizeOtherItemsByKind(
  report: OtherItemsReport,
  snapshot: LoadedSnapshot,
): OtherItemsKindSummary {
  const filtered = filterOtherItems(report, snapshot);
  if (!filtered.supported) {
    return { supported: false, reason: filtered.reason };
  }

  const skillItems: OtherItem[] = [];
  const toolItems: OtherItem[] = [];
  for (const item of filtered.items) {
    if (item.kind === "skill") skillItems.push(item);
    else toolItems.push(item);
  }

  const skills = summarizeOtherItems(skillItems);
  const tools = summarizeOtherItems(toolItems);
  const total = summarizeOtherItems(filtered.items);

  return {
    supported: true,
    skills,
    tools,
    total,
  };
}

/** Renders a read-only skills-versus-tools breakdown of outside usage. */
export function otherItemsKindSummarySection(
  report: OtherItemsReport,
  snapshot: LoadedSnapshot,
): ViewElement {
  const summary = summarizeOtherItemsByKind(report, snapshot);
  if (!summary.supported) {
    return el(
      "section",
      { "aria-label": SECTION_HEADING },
      el("h2", {}, SECTION_HEADING),
      el(
        "p",
        {},
        `Breakdown unavailable: this agent does not report them: ${summary.reason}`,
      ),
      el("p", {}, CONTEXT_NOTE),
    );
  }

  if (summary.total.count === 0) {
    return el(
      "section",
      { "aria-label": SECTION_HEADING },
      el("h2", {}, SECTION_HEADING),
      el("p", {}, "None reported"),
      el(
        "ul",
        {},
        el("li", {}, formatKindLine("Skills", summary.skills)),
        el("li", {}, formatKindLine("Tools", summary.tools)),
      ),
      el("p", {}, CONTEXT_NOTE),
    );
  }

  return el(
    "section",
    { "aria-label": SECTION_HEADING },
    el("h2", {}, SECTION_HEADING),
    el("p", {}, formatTotalLine(summary.total)),
    el(
      "ul",
      {},
      el("li", {}, formatKindLine("Skills", summary.skills)),
      el("li", {}, formatKindLine("Tools", summary.tools)),
    ),
    el("p", {}, CONTEXT_NOTE),
  );
}

/** Composes the loaded items and outside inventory view with a kind breakdown. */
export function loadedItemsWithKindSummary(
  snapshot: LoadedSnapshot,
  report: OtherItemsReport,
  notice?: string,
): PickerView {
  const base = loadedItemsWithOtherView(snapshot, report, notice);
  const section = otherItemsKindSummarySection(report, snapshot);
  return {
    title: base.title,
    body: [...base.body, section],
    announcement: base.announcement,
  };
}

import { estimateItemSize } from "../../core/src/item-size.ts";
import {
  summarizeOtherItems,
  type OtherItem,
  type OtherItemsReport,
  type OtherItemsSummary,
} from "./other-items.ts";
import { loadedItemsWithOtherView } from "./other-usage-summary.ts";
import type { LoadedSnapshot } from "./loaded-items.ts";
import { el, type PickerView, type ViewElement } from "./picker-view.ts";

export type OtherInventoryContextText = {
  readonly kind: OtherItem["kind"];
  readonly name: string;
  readonly text: string;
};

export type OtherInventoryRoundingTotals =
  | {
      readonly supported: false;
      readonly reason: string;
    }
  | {
      readonly supported: true;
      readonly reportedSummary: OtherItemsSummary;
      readonly reportedWithoutText: number;
      readonly unmatchedText: number;
      readonly contextsWithoutItem: number;
      readonly contextCoverage: "complete" | "incomplete";
      readonly textTotal: {
        readonly combinedTokens: number;
        readonly separatelyRoundedTokens: number;
        readonly roundingContribution: number;
      } | null;
    };

type TextTotal = {
  readonly combinedTokens: number;
  readonly separatelyRoundedTokens: number;
  readonly roundingContribution: number;
};

function itemKey(item: Pick<OtherItem, "kind" | "name">): string {
  return JSON.stringify([item.kind, item.name]);
}

/**
 * Compares supplied context text with each reported size by kind and name.
 * Duplicate identities are paired by occurrence; a text total is returned
 * only when every report row has a matching text estimate.
 */
export function summarizeOtherInventoryRoundingTotals(
  report: OtherItemsReport,
  contexts: readonly OtherInventoryContextText[],
): OtherInventoryRoundingTotals {
  if (!report.supported) return { supported: false, reason: report.reason };

  const reportedSummary = summarizeOtherItems(report.items);
  const contextGroups = new Map<string, OtherInventoryContextText[]>();
  for (const entry of contexts) {
    const key = itemKey(entry);
    const group = contextGroups.get(key) ?? [];
    group.push(entry);
    contextGroups.set(key, group);
  }

  let reportedWithoutText = 0;
  let unmatchedText = 0;
  let separatelyRoundedTokens = 0;
  const matchedTexts: string[] = [];
  const consumedByKey = new Map<string, number>();

  for (const item of report.items) {
    const key = itemKey(item);
    const index = consumedByKey.get(key) ?? 0;
    const entry = contextGroups.get(key)?.[index];
    consumedByKey.set(key, index + 1);
    if (entry === undefined) {
      if (item.tokens !== null) reportedWithoutText += 1;
      continue;
    }

    const estimatedTokens = estimateItemSize(entry.text);
    if (item.tokens === null || item.tokens !== estimatedTokens) {
      unmatchedText += 1;
      continue;
    }
    separatelyRoundedTokens += estimatedTokens;
    matchedTexts.push(entry.text);
  }

  const contextsWithoutItem = [...contextGroups.entries()].reduce(
    (total, [key, entries]) =>
      total + Math.max(0, entries.length - (consumedByKey.get(key) ?? 0)),
    0,
  );
  const contextCoverage =
    reportedWithoutText === 0 &&
    unmatchedText === 0 &&
    contextsWithoutItem === 0
      ? "complete"
      : "incomplete";
  const textTotal =
    report.items.length > 0 && contextCoverage === "complete"
      ? (() => {
          const combinedTokens = estimateItemSize(matchedTexts.join(""));
          return {
            combinedTokens,
            separatelyRoundedTokens,
            roundingContribution: separatelyRoundedTokens - combinedTokens,
          };
        })()
      : null;

  return {
    supported: true,
    reportedSummary,
    reportedWithoutText,
    unmatchedText,
    contextsWithoutItem,
    contextCoverage,
    textTotal,
  };
}

function countLabel(
  count: number,
  singular: string,
  plural = `${singular}s`,
): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function formatTotal(total: TextTotal): string {
  const combined = countLabel(total.combinedTokens, "token");
  const separate = countLabel(total.separatelyRoundedTokens, "token");
  const contribution = countLabel(total.roundingContribution, "token");
  if (total.roundingContribution === 0) {
    return `The combined text and the separately rounded items both estimate to ${separate}; separate rounding adds no tokens.`;
  }
  return `Each item is rounded up on its own, so the reported total is ${separate}; the combined text estimates to ${combined}. Rounding each item separately contributes ${contribution}.`;
}

/** Renders the text-based explanation beside the existing outside inventory. */
export function otherInventoryRoundingTotalsSection(
  report: OtherItemsReport,
  contexts: readonly OtherInventoryContextText[],
): ViewElement {
  const result = summarizeOtherInventoryRoundingTotals(report, contexts);
  if (!result.supported) {
    return el(
      "section",
      { "aria-label": "Outside inventory rounding" },
      el("h2", {}, "Outside inventory rounding"),
      el("p", {}, `A text-based total is unavailable: ${result.reason}.`),
    );
  }

  if (result.reportedSummary.count === 0) {
    return el(
      "section",
      { "aria-label": "Outside inventory rounding" },
      el("h2", {}, "Outside inventory rounding"),
      el("p", {}, "No outside items were reported."),
    );
  }

  const details: string[] = [];
  if (result.reportedWithoutText > 0) {
    details.push(
      `${countLabel(result.reportedWithoutText, "reported size")} without matching text`,
    );
  }
  if (result.reportedSummary.unknownSizes > 0) {
    details.push(
      `${countLabel(result.reportedSummary.unknownSizes, "unknown size")}`,
    );
  }
  if (result.unmatchedText > 0) {
    details.push(
      `${countLabel(result.unmatchedText, "text estimate")} does not match its reported size`,
    );
  }
  if (result.contextsWithoutItem > 0) {
    details.push(
      `${countLabel(result.contextsWithoutItem, "text entry")} has no reported item`,
    );
  }

  const explanation =
    result.textTotal === null
      ? "A combined text total is unavailable because the supplied context text does not cover and match every reported item size."
      : formatTotal(result.textTotal);
  return el(
    "section",
    { "aria-label": "Outside inventory rounding" },
    el("h2", {}, "Outside inventory rounding"),
    el("p", {}, explanation),
    ...(details.length === 0 ? [] : [el("p", {}, details.join("; ") + ".")]),
    el(
      "p",
      {},
      `Existing reported summary: ${result.reportedSummary.count} ${result.reportedSummary.count === 1 ? "item" : "items"}, about ${result.reportedSummary.knownTokens} tokens (estimate).`,
    ),
    el(
      "p",
      {},
      "Outside items do not change the load score, and Tool Belts cannot unload them.",
    ),
  );
}

/** Adds the read-only explanation without changing the loaded items actions. */
export function loadedItemsWithOtherInventoryRoundingTotals(
  snapshot: LoadedSnapshot,
  report: OtherItemsReport,
  contexts: readonly OtherInventoryContextText[],
  notice?: string,
): PickerView {
  const base = loadedItemsWithOtherView(snapshot, report, notice);
  return {
    title: base.title,
    body: [...base.body, otherInventoryRoundingTotalsSection(report, contexts)],
    announcement: base.announcement,
  };
}

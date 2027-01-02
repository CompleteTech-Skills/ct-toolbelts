import { el } from "./picker-view.ts";
import type { ViewElement } from "./picker-view.ts";
import type { LoadedRow } from "./loaded-items.ts";
import {
  findRetained,
  retainedAnnouncement,
  retainedSection,
} from "./retained-items.ts";
import type {
  ItemInSession,
  NewSessionSupport,
  RetainedItem,
} from "./retained-items.ts";

export type RetainedItemSizeShareInput = {
  /** Current session items passed to findRetained to identify unloaded items still in context. */
  readonly items: readonly ItemInSession[];
  /** Currently loaded rows displayed in the Tool Belts context view. */
  readonly loaded: readonly LoadedRow[];
  /** Optional staying rows already surfaced by the caller; deduplicated by ID against items and loaded. */
  readonly staying?: readonly LoadedRow[];
  /** Support status for starting a new session. */
  readonly newSession: NewSessionSupport;
  /** Optional label describing the supplied usage evidence behind token estimates. */
  readonly evidenceLabel?: string;
  /** Maximum number of largest remaining contributors to show (defaults to 3). */
  readonly topContributorsLimit?: number;
};

export type RetainedContributor = {
  readonly id: string;
  readonly kind: "skill" | "tool";
  readonly name: string;
  readonly tokens: number;
  /** Percentage of total counted item tokens, or null when the denominator is zero. */
  readonly sharePercent: number | null;
};

export type RetainedItemSizeShareSummary = {
  readonly retained: readonly RetainedItem[];
  readonly loadedTokens: number;
  readonly retainedTokens: number;
  readonly totalTokens: number;
  /** Retained share of total counted item tokens, or null when totalTokens is zero. */
  readonly retainedSharePercent: number | null;
  readonly contributors: readonly RetainedContributor[];
  readonly evidenceLabel: string;
};

export type RetainedItemSizeShareView = {
  readonly summary: RetainedItemSizeShareSummary;
  readonly shareSection: ViewElement | null;
  readonly retained: ViewElement | null;
  readonly body: readonly ViewElement[];
  readonly announcement: string | null;
};

const DEFAULT_EVIDENCE_LABEL = "supplied usage evidence";
const DEFAULT_TOP_CONTRIBUTORS_LIMIT = 3;

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareItems(left: RetainedItem, right: RetainedItem): number {
  return (
    right.tokens - left.tokens ||
    compareCodeUnits(left.name, right.name) ||
    compareCodeUnits(left.id, right.id)
  );
}

function indexCheckedRows<T extends RetainedItem>(
  rows: readonly T[],
): Map<string, T> {
  const byId = new Map<string, T>();
  for (const row of rows) {
    if (!Number.isFinite(row.tokens) || row.tokens < 0) {
      throw new RangeError("Item tokens must be a finite, non-negative number");
    }
    if (byId.has(row.id)) {
      throw new RangeError(`Repeated item id: ${row.id}`);
    }
    byId.set(row.id, { ...row });
  }
  return byId;
}

function toRetained(item: RetainedItem): RetainedItem {
  return {
    id: item.id,
    kind: item.kind,
    name: item.name,
    tokens: item.tokens,
  };
}

function roundPercent(numerator: number, denominator: number): number | null {
  if (denominator === 0) return null;
  return Number(((numerator / denominator) * 100).toFixed(1));
}

function formatPercent(percent: number): string {
  return Number.isInteger(percent) ? `${percent}%` : `${percent.toFixed(1)}%`;
}

function formatSharePercent(
  percent: number,
  numerator: number,
  denominator: number,
): string {
  if (numerator === 0) return "0%";
  if (numerator === denominator) return "100%";
  if (percent === 0) return "less than 0.1%";
  if (percent === 100) return "more than 99.9%";
  return formatPercent(percent);
}

function duplicateNames(items: readonly RetainedItem[]): Set<string> {
  const counts = new Map<string, number>();
  for (const item of items) {
    counts.set(item.name, (counts.get(item.name) ?? 0) + 1);
  }
  const duplicates = new Set<string>();
  for (const [name, count] of counts) {
    if (count > 1) duplicates.add(name);
  }
  return duplicates;
}

function resolveEvidenceLabel(value: string | undefined): string {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? DEFAULT_EVIDENCE_LABEL : trimmed;
}

function resolveTopContributorsLimit(value: number | undefined): number {
  const limit = value ?? DEFAULT_TOP_CONTRIBUTORS_LIMIT;
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new RangeError(
      "topContributorsLimit must be a positive safe integer",
    );
  }
  return limit;
}

function sumTokens(items: Iterable<RetainedItem>): number {
  let total = 0;
  for (const item of items) {
    total += item.tokens;
  }
  return total;
}

function shareSummaryText(summary: RetainedItemSizeShareSummary): string {
  if (summary.retainedSharePercent === null) {
    return `About ${summary.retainedTokens} retained tokens out of ${summary.totalTokens} counted item tokens (estimate from ${summary.evidenceLabel}).`;
  }
  const shareText = formatSharePercent(
    summary.retainedSharePercent,
    summary.retainedTokens,
    summary.totalTokens,
  );
  return `About ${summary.retainedTokens} retained tokens out of ${summary.totalTokens} counted item tokens (${shareText} — estimate from ${summary.evidenceLabel}).`;
}

/**
 * Compute how much of the displayed Tool Belts item context comes from unloaded
 * items still in context by composing findRetained with the current loaded and
 * staying rows. Contains no score math, no unload controls, and no session
 * action handlers.
 */
export function summarizeRetainedItemSizeShare(
  input: RetainedItemSizeShareInput,
): RetainedItemSizeShareSummary {
  const evidenceLabel = resolveEvidenceLabel(input.evidenceLabel);
  const limit = resolveTopContributorsLimit(input.topContributorsLimit);

  const discoveredRetained = findRetained(input.items);
  const itemsById = new Map<string, ItemInSession>();
  for (const item of input.items) {
    itemsById.set(item.id, item);
  }

  const loadedById = indexCheckedRows(input.loaded);
  const stayingById = indexCheckedRows(input.staying ?? []);

  const retainedById = new Map<string, RetainedItem>();
  for (const item of discoveredRetained) {
    if (!loadedById.has(item.id)) {
      retainedById.set(item.id, toRetained(item));
    }
  }
  for (const [id, row] of stayingById) {
    if (!loadedById.has(id) && !itemsById.has(id)) {
      retainedById.set(id, toRetained(row));
    }
  }

  const retained = [...retainedById.values()].sort(compareItems);
  const loadedTokens = sumTokens(loadedById.values());
  const retainedTokens = sumTokens(retained);
  const totalTokens = loadedTokens + retainedTokens;
  const retainedSharePercent = roundPercent(retainedTokens, totalTokens);

  const contributors: RetainedContributor[] = retained
    .filter((item) => item.tokens > 0)
    .slice(0, limit)
    .map((item) => ({
      id: item.id,
      kind: item.kind,
      name: item.name,
      tokens: item.tokens,
      sharePercent: roundPercent(item.tokens, totalTokens),
    }));

  return {
    retained,
    loadedTokens,
    retainedTokens,
    totalTokens,
    retainedSharePercent,
    contributors,
    evidenceLabel,
  };
}

/**
 * Render the retained item size share summary alongside the existing
 * retainedSection and its new-session offer or support explanation.
 * Retained rows never receive an unload control.
 */
export function buildRetainedItemSizeShareView(
  input: RetainedItemSizeShareInput,
): RetainedItemSizeShareView {
  const summary = summarizeRetainedItemSizeShare(input);
  if (summary.retained.length === 0) {
    return {
      summary,
      shareSection: null,
      retained: null,
      body: [],
      announcement: null,
    };
  }

  const summaryText = shareSummaryText(summary);
  const disambiguate = duplicateNames(summary.retained);
  const sectionChildren: ViewElement[] = [
    el("h2", {}, "Retained context share"),
    el("p", {}, summaryText),
  ];

  if (summary.contributors.length > 0) {
    sectionChildren.push(
      el("h3", {}, "Largest remaining contributors"),
      el(
        "ul",
        {},
        ...summary.contributors.map((item) => {
          const display = disambiguate.has(item.name)
            ? `${item.name} (${item.id})`
            : item.name;
          const detail =
            item.sharePercent === null
              ? `${item.kind}: ${display} — about ${item.tokens} tokens (estimate)`
              : `${item.kind}: ${display} — about ${item.tokens} tokens (${formatSharePercent(item.sharePercent, item.tokens, summary.totalTokens)} of counted items, estimate)`;
          return el("li", {}, detail);
        }),
      ),
    );
  }

  const shareSection = el(
    "section",
    { id: "retained-size-share" },
    ...sectionChildren,
  );
  const retained = retainedSection(summary.retained, input.newSession);
  const body: ViewElement[] = [shareSection];
  if (retained !== null) body.push(retained);

  const announcementParts = [summaryText];
  const retainedNote = retainedAnnouncement(summary.retained);
  if (retainedNote !== null) announcementParts.push(retainedNote);

  return {
    summary,
    shareSection,
    retained,
    body,
    announcement: announcementParts.join(" "),
  };
}

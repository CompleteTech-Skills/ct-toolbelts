import type { SearchAllResult, SkippedSource } from "./parallel-search.ts";

export type SourceDeadlineOutcome = "empty" | "items" | "more" | "skipped";

export type SourceDeadlineEntry =
  | {
      readonly source: string;
      readonly outcome: "empty" | "items" | "more";
      readonly completed: true;
      readonly empty: boolean;
      readonly itemCount: number;
      readonly more: boolean;
    }
  | {
      readonly source: string;
      readonly outcome: "skipped";
      readonly completed: false;
      readonly empty: false;
      readonly itemCount: 0;
      readonly more: false;
      readonly reason: SkippedSource["reason"];
      readonly message: string;
      readonly retryAt?: number;
    };

export type SourceDeadlineCounts = {
  readonly requested: number;
  readonly completed: number;
  readonly empty: number;
  readonly items: number;
  readonly more: number;
  readonly skipped: number;
  readonly rawItemsBeforeMerge: number;
};

export type SourceDeadlineSummary = {
  readonly complete: boolean;
  readonly partial: boolean;
  readonly hasMore: boolean;
  readonly counts: SourceDeadlineCounts;
  readonly sources: readonly SourceDeadlineEntry[];
  readonly skipped: readonly SkippedSource[];
  readonly summary: string;
};

const VALID_SKIP_REASONS = new Set<string>([
  "offline",
  "limit-reached",
  "sign-in-needed",
  "bad-response",
  "not-installed",
  "timeout",
  "error",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function formatRetryAt(retryAt: number): string {
  const date = new Date(retryAt);
  if (Number.isNaN(date.getTime())) {
    return String(retryAt);
  }
  return date.toISOString();
}

function plural(count: number, singular: string, pluralForm: string): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function cloneSkipped(entry: SkippedSource): SkippedSource {
  const copy: SkippedSource = {
    source: entry.source,
    reason: entry.reason,
    message: entry.message,
    ...(entry.retryAt === undefined ? {} : { retryAt: entry.retryAt }),
  };
  return Object.freeze(copy);
}

function formatSkippedDetail(entry: SkippedSource): string {
  const retryText =
    entry.retryAt === undefined
      ? ""
      : `, retry at ${formatRetryAt(entry.retryAt)}`;
  return `${entry.source} (${entry.reason}${retryText})`;
}

/**
 * Build a read-only summary explaining what a time-limited searchAllSources
 * result covered, preserving the requested source order.
 *
 * Counts are explicitly reported before duplicate merging. A partial empty
 * result is never described as proof that nothing exists.
 */
export function summarizeSourceDeadline<R>(
  result: SearchAllResult<R>,
  requestedOrder: readonly string[],
): SourceDeadlineSummary {
  if (!isRecord(result)) {
    throw new TypeError("Search result must be an object.");
  }
  if (!Array.isArray(result.found) || !Array.isArray(result.skipped)) {
    throw new TypeError("Search result found and skipped must be arrays.");
  }
  if (!Array.isArray(requestedOrder)) {
    throw new TypeError("Requested source order must be an array.");
  }

  const orderedSources: string[] = [];
  const requestedSet = new Set<string>();
  for (const name of requestedOrder) {
    if (typeof name !== "string" || name.length === 0) {
      throw new RangeError("Requested source names must be non-empty strings.");
    }
    if (requestedSet.has(name)) {
      throw new RangeError(`Duplicate requested source name: ${name}`);
    }
    requestedSet.add(name);
    orderedSources.push(name);
  }

  const foundBySource = new Map<string, { itemCount: number; more: boolean }>();
  for (const entry of result.found) {
    if (
      !isRecord(entry) ||
      typeof entry.source !== "string" ||
      !Array.isArray(entry.results) ||
      typeof entry.more !== "boolean"
    ) {
      throw new RangeError("Invalid found source entry.");
    }
    if (!requestedSet.has(entry.source)) {
      throw new RangeError(
        `Found source was not in requested order: ${entry.source}`,
      );
    }
    if (foundBySource.has(entry.source)) {
      throw new RangeError(`Duplicate found source entry: ${entry.source}`);
    }
    foundBySource.set(entry.source, {
      itemCount: entry.results.length,
      more: entry.more,
    });
  }

  const skippedBySource = new Map<string, SkippedSource>();
  for (const entry of result.skipped) {
    if (
      !isRecord(entry) ||
      typeof entry.source !== "string" ||
      typeof entry.reason !== "string" ||
      !VALID_SKIP_REASONS.has(entry.reason) ||
      typeof entry.message !== "string" ||
      (entry.retryAt !== undefined &&
        (typeof entry.retryAt !== "number" || !Number.isFinite(entry.retryAt)))
    ) {
      throw new RangeError("Invalid skipped source entry.");
    }
    if (!requestedSet.has(entry.source)) {
      throw new RangeError(
        `Skipped source was not in requested order: ${entry.source}`,
      );
    }
    if (skippedBySource.has(entry.source)) {
      throw new RangeError(`Duplicate skipped source entry: ${entry.source}`);
    }
    if (foundBySource.has(entry.source)) {
      throw new RangeError(
        `Source appeared in both found and skipped: ${entry.source}`,
      );
    }
    skippedBySource.set(entry.source, cloneSkipped(entry as SkippedSource));
  }

  let emptyCount = 0;
  let itemsCount = 0;
  let moreCount = 0;
  let skippedCount = 0;
  let rawItemsBeforeMerge = 0;

  const sources: SourceDeadlineEntry[] = [];
  const skipped: SkippedSource[] = [];
  const emptyNames: string[] = [];
  const itemDetails: string[] = [];
  const moreDetails: string[] = [];
  const skippedDetails: string[] = [];

  for (const name of orderedSources) {
    const found = foundBySource.get(name);
    const skip = skippedBySource.get(name);

    if (found) {
      rawItemsBeforeMerge += found.itemCount;
      const isEmpty = found.itemCount === 0;
      const outcome = found.more ? "more" : isEmpty ? "empty" : "items";

      if (outcome === "more") {
        moreCount += 1;
        moreDetails.push(
          `${name} (${plural(found.itemCount, "item", "items")} before merge, more pages)`,
        );
      } else if (outcome === "empty") {
        emptyCount += 1;
        emptyNames.push(name);
      } else {
        itemsCount += 1;
        itemDetails.push(
          `${name} (${plural(found.itemCount, "item", "items")} before merge)`,
        );
      }

      sources.push(
        Object.freeze({
          source: name,
          outcome,
          completed: true,
          empty: isEmpty,
          itemCount: found.itemCount,
          more: found.more,
        }),
      );
      continue;
    }

    if (skip) {
      skippedCount += 1;
      skipped.push(skip);
      skippedDetails.push(formatSkippedDetail(skip));
      sources.push(
        Object.freeze({
          source: name,
          outcome: "skipped",
          completed: false,
          empty: false,
          itemCount: 0,
          more: false,
          reason: skip.reason,
          message: skip.message,
          ...(skip.retryAt === undefined ? {} : { retryAt: skip.retryAt }),
        }),
      );
      continue;
    }

    throw new RangeError(`Missing outcome for requested source: ${name}`);
  }

  const requestedCount = orderedSources.length;
  const completedCount = emptyCount + itemsCount + moreCount;
  const complete = skippedCount === 0;
  const partial = skippedCount > 0;
  const hasMore = moreCount > 0;

  const counts: SourceDeadlineCounts = Object.freeze({
    requested: requestedCount,
    completed: completedCount,
    empty: emptyCount,
    items: itemsCount,
    more: moreCount,
    skipped: skippedCount,
    rawItemsBeforeMerge,
  });

  const summary = buildSummaryText({
    counts,
    complete,
    emptyNames,
    itemDetails,
    moreDetails,
    skippedDetails,
  });

  return Object.freeze({
    complete,
    partial,
    hasMore,
    counts,
    sources: Object.freeze(sources),
    skipped: Object.freeze(skipped),
    summary,
  });
}

function buildSummaryText(parts: {
  counts: SourceDeadlineCounts;
  complete: boolean;
  emptyNames: string[];
  itemDetails: string[];
  moreDetails: string[];
  skippedDetails: string[];
}): string {
  const {
    counts,
    complete,
    emptyNames,
    itemDetails,
    moreDetails,
    skippedDetails,
  } = parts;

  if (counts.requested === 0) {
    return "No sources were requested.";
  }

  const statusLabel = complete ? "complete" : "partial";
  const lines = [
    `Searched ${plural(counts.requested, "requested source", "requested sources")} (${statusLabel}; ${counts.completed} completed, ${counts.skipped} skipped; ${plural(counts.rawItemsBeforeMerge, "item", "items")} before duplicate merging).`,
  ];

  if (itemDetails.length > 0) {
    lines.push(`Completed with items: ${itemDetails.join(", ")}.`);
  }
  if (emptyNames.length > 0) {
    lines.push(`Empty: ${emptyNames.join(", ")}.`);
  }
  if (moreDetails.length > 0) {
    lines.push(`More pages: ${moreDetails.join(", ")}.`);
  }
  if (skippedDetails.length > 0) {
    lines.push(`Skipped: ${skippedDetails.join(", ")}.`);
  }
  if (counts.rawItemsBeforeMerge === 0) {
    if (complete) {
      lines.push("All requested sources returned empty replies.");
    } else {
      lines.push(
        "Partial empty result: skipped sources were not searched, so this does not show that nothing exists.",
      );
    }
  }

  return lines.join(" ");
}

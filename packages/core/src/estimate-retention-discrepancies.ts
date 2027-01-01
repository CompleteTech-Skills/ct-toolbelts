import {
  contextUsage,
  type SeenEvent,
  type UsageItem,
} from "./estimated-usage.ts";

/** A separately supplied item from the same instant as the fallback estimate. */
export type ReportedUsageItem = (
  { kind: "skill"; serverId?: never } | { kind: "tool"; serverId: string }
) & {
  name: string;
  /** Missing or null means the report did not provide a usable token count. */
  tokens?: number | null;
};

export type EstimateRetentionDiscrepancySummary = {
  estimatedItemCount: number;
  reportedItemCount: number;
  /** Estimated items absent from the report, including context kept after unload. */
  retainedEstimateOnly: { itemCount: number; estimatedTokens: number };
  reportOnly: {
    itemCount: number;
    knownCount: number;
    unknownCount: number;
    reportedTokens: number;
  };
  matched: {
    itemCount: number;
    knownCount: number;
    unknownCount: number;
    /** Token totals include matched pairs with a known report count only. */
    estimatedTokens: number;
    reportedTokens: number;
    /** Estimate minus report, over pairs with known report counts. */
    signedDifferenceTokens: number;
    overestimatedTokens: number;
    underestimatedTokens: number;
  };
};

function identity(item: {
  kind: string;
  name: string;
  serverId?: string;
}): string {
  return JSON.stringify([item.kind, item.name, item.serverId ?? null]);
}

function validateReportedItem(item: ReportedUsageItem): void {
  if (typeof item !== "object" || item === null) {
    throw new TypeError("Each reported usage item must be an object");
  }
  if (
    (item.kind !== "skill" && item.kind !== "tool") ||
    typeof item.name !== "string" ||
    item.name.length === 0 ||
    (item.kind === "tool" &&
      (typeof item.serverId !== "string" || item.serverId.length === 0)) ||
    (item.kind === "skill" && item.serverId !== undefined)
  ) {
    throw new TypeError("Reported usage item has an invalid identity");
  }
  if (
    item.tokens !== undefined &&
    item.tokens !== null &&
    (!Number.isSafeInteger(item.tokens) || item.tokens < 0)
  ) {
    throw new RangeError(
      "Reported usage tokens must be a non-negative safe integer, null, or undefined",
    );
  }
}

/**
 * Compare contextUsage's event-based fallback with a same-instant usage report.
 * Results contain aggregate counts and token totals only; item text and names
 * are never copied into the returned summary.
 */
export function compareEstimateRetentionDiscrepancies(input: {
  events: readonly SeenEvent[];
  reported: readonly ReportedUsageItem[];
}): EstimateRetentionDiscrepancySummary {
  if (typeof input !== "object" || input === null) {
    throw new TypeError("Comparison input must be an object");
  }
  if (!Array.isArray(input.events) || !Array.isArray(input.reported)) {
    throw new TypeError("Events and reported usage must be arrays");
  }

  const estimated: UsageItem[] = contextUsage({
    events: input.events,
  }).items.filter(
    (item) =>
      item.inContext !== false &&
      !(item.kind === "tool" && item.definitionInContext === false),
  );
  const reportByIdentity = new Map<string, ReportedUsageItem>();
  for (const item of input.reported) {
    validateReportedItem(item);
    const key = identity(item);
    if (reportByIdentity.has(key)) {
      throw new RangeError("Reported usage contains a duplicate item identity");
    }
    reportByIdentity.set(key, item);
  }

  const estimatedKeys = new Set<string>();
  let retainedEstimateTokens = 0;
  let reportOnlyKnownCount = 0;
  let reportOnlyUnknownCount = 0;
  let reportOnlyTokens = 0;
  let matchedKnownCount = 0;
  let matchedUnknownCount = 0;
  let matchedEstimatedTokens = 0;
  let matchedReportedTokens = 0;
  let overestimatedTokens = 0;
  let underestimatedTokens = 0;

  for (const item of estimated) {
    const key = identity(item);
    estimatedKeys.add(key);
    const report = reportByIdentity.get(key);
    if (report === undefined) {
      retainedEstimateTokens += item.tokens;
      continue;
    }
    if (report.tokens === undefined || report.tokens === null) {
      matchedUnknownCount += 1;
      continue;
    }

    matchedKnownCount += 1;
    matchedEstimatedTokens += item.tokens;
    matchedReportedTokens += report.tokens;
    const difference = item.tokens - report.tokens;
    if (difference > 0) overestimatedTokens += difference;
    if (difference < 0) underestimatedTokens += -difference;
  }

  let reportOnlyCount = 0;
  for (const [key, item] of reportByIdentity) {
    if (estimatedKeys.has(key)) continue;
    reportOnlyCount += 1;
    if (item.tokens === undefined || item.tokens === null) {
      reportOnlyUnknownCount += 1;
    } else {
      reportOnlyKnownCount += 1;
      reportOnlyTokens += item.tokens;
    }
  }

  const signedDifferenceTokens = matchedEstimatedTokens - matchedReportedTokens;
  return {
    estimatedItemCount: estimated.length,
    reportedItemCount: reportByIdentity.size,
    retainedEstimateOnly: {
      itemCount: estimated.length - matchedKnownCount - matchedUnknownCount,
      estimatedTokens: retainedEstimateTokens,
    },
    reportOnly: {
      itemCount: reportOnlyCount,
      knownCount: reportOnlyKnownCount,
      unknownCount: reportOnlyUnknownCount,
      reportedTokens: reportOnlyTokens,
    },
    matched: {
      itemCount: matchedKnownCount + matchedUnknownCount,
      knownCount: matchedKnownCount,
      unknownCount: matchedUnknownCount,
      estimatedTokens: matchedEstimatedTokens,
      reportedTokens: matchedReportedTokens,
      signedDifferenceTokens,
      overestimatedTokens,
      underestimatedTokens,
    },
  };
}

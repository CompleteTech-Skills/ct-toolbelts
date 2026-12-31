import {
  compareItemEstimates,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

/** A named selection and its independently supplied token budget. */
export type MissingReadingBoundsGroupInput = {
  name: string;
  budgetTokens: number;
  observations: readonly ItemSizeObservation[];
};

export type MissingReadingBoundsStatus =
  | "agreement-fit"
  | "agreement-overflow"
  | "false-fit"
  | "false-overflow"
  | "incomplete-within-budget"
  | "incomplete-proven-overflow";

export type MissingReadingBoundsGroup = {
  name: string;
  evidence: "fixture" | "supplied-measurements";
  budgetTokens: number;
  itemCount: number;
  measuredCount: number;
  missingCount: number;
  /** Sum of per-item ceilings from compareItemEstimates. */
  estimatedTokens: number;
  /** Exact total, or null while any measurement is absent. */
  measuredTokens: number | null;
  /** Sum of known nonnegative readings; a lower bound when incomplete. */
  measuredLowerBound: number;
  /** Additional tokens needed to make the known lower bound exceed budget. */
  additionalTokensToExceedBudget: number;
  /** Estimate minus exact measured total, only for complete supplied evidence. */
  actualError: number | null;
  estimatedMargin: number;
  measuredMargin: number | null;
  status: MissingReadingBoundsStatus;
};

export type MissingReadingBoundsSummary = {
  groups: MissingReadingBoundsGroup[];
  falseFits: number;
  falseOverflows: number;
  agreements: number;
  incomplete: number;
  provenOverflows: number;
};

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function addSafe(total: number, value: number, label: string): number {
  const next = total + value;
  if (!Number.isSafeInteger(next)) {
    throw new RangeError(`${label} exceeds safe integer range`);
  }
  return next;
}

/**
 * Compare estimated and measured group totals with a budget. Known readings
 * form a lower bound for incomplete groups; absent readings are never treated
 * as zero. Sources prefixed with "synthetic:" are labelled fixtures and do
 * not produce an actual error. Context text is never returned.
 */
export function summarizeMissingReadingBounds(
  groups: readonly MissingReadingBoundsGroupInput[],
): MissingReadingBoundsSummary {
  if (!Array.isArray(groups)) {
    throw new TypeError("Groups must be an array");
  }

  const results: MissingReadingBoundsGroup[] = [];
  let falseFits = 0;
  let falseOverflows = 0;
  let agreements = 0;
  let incomplete = 0;
  let provenOverflows = 0;

  for (const group of groups) {
    if (typeof group !== "object" || group === null) {
      throw new TypeError("Each group must be an object");
    }
    if (typeof group.name !== "string" || group.name.trim().length === 0) {
      throw new TypeError("Group name must be a non-empty string");
    }
    if (
      typeof group.budgetTokens !== "number" ||
      !Number.isSafeInteger(group.budgetTokens) ||
      group.budgetTokens < 0
    ) {
      throw new RangeError(
        "Group budgetTokens must be a non-negative safe integer",
      );
    }

    const comparison = compareItemEstimates(group.observations);
    let estimatedTokens = 0;
    let measuredLowerBound = 0;
    let fixture = false;
    const seenIds = new Set<string>();
    for (const item of comparison.items) {
      if (seenIds.has(item.id)) {
        throw new RangeError(`Duplicate observation id: ${item.id}`);
      }
      seenIds.add(item.id);

      estimatedTokens = addSafe(
        estimatedTokens,
        item.estimatedTokens,
        "Estimated total",
      );
      if (item.source.startsWith("synthetic:")) fixture = true;
      if (item.status === "measured") {
        measuredLowerBound = addSafe(
          measuredLowerBound,
          item.measuredTokens,
          "Measured total",
        );
      }
    }

    const measuredTokens =
      comparison.unknownCount === 0 ? normalizeZero(measuredLowerBound) : null;
    const estimatedMargin = normalizeZero(group.budgetTokens - estimatedTokens);
    const measuredMargin =
      measuredTokens === null
        ? null
        : normalizeZero(group.budgetTokens - measuredTokens);
    const additionalTokensToExceedBudget =
      measuredLowerBound > group.budgetTokens
        ? 0
        : addSafe(
            group.budgetTokens - measuredLowerBound,
            1,
            "Additional tokens to exceed budget",
          );

    let status: MissingReadingBoundsStatus;
    if (measuredMargin === null) {
      incomplete += 1;
      if (measuredLowerBound > group.budgetTokens) {
        status = "incomplete-proven-overflow";
        provenOverflows += 1;
      } else {
        status = "incomplete-within-budget";
      }
    } else if (estimatedMargin >= 0 && measuredMargin < 0) {
      status = "false-fit";
      falseFits += 1;
    } else if (estimatedMargin < 0 && measuredMargin >= 0) {
      status = "false-overflow";
      falseOverflows += 1;
    } else if (estimatedMargin >= 0) {
      status = "agreement-fit";
      agreements += 1;
    } else {
      status = "agreement-overflow";
      agreements += 1;
    }

    results.push({
      name: group.name,
      evidence: fixture ? "fixture" : "supplied-measurements",
      budgetTokens: group.budgetTokens,
      itemCount: comparison.items.length,
      measuredCount: comparison.sampleCount,
      missingCount: comparison.unknownCount,
      estimatedTokens,
      measuredTokens,
      measuredLowerBound: normalizeZero(measuredLowerBound),
      additionalTokensToExceedBudget,
      actualError:
        fixture || measuredTokens === null
          ? null
          : normalizeZero(estimatedTokens - measuredTokens),
      estimatedMargin,
      measuredMargin,
      status,
    });
  }

  return {
    groups: results,
    falseFits,
    falseOverflows,
    agreements,
    incomplete,
    provenOverflows,
  };
}

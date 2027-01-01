import {
  compareItemEstimates,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

/** A named selection and its independently supplied token budget. */
export type EstimateBudgetGroupInput = {
  name: string;
  budgetTokens: number;
  observations: readonly ItemSizeObservation[];
};

export type EstimateBudgetCrossingStatus =
  | "false-fit"
  | "false-overflow"
  | "agreement-fit"
  | "agreement-overflow"
  | "incomplete";

export type EstimateBudgetGroupResult = {
  name: string;
  budgetTokens: number;
  itemCount: number;
  measuredCount: number;
  missingCount: number;
  /** Sum of per-item ceilings from compareItemEstimates. */
  estimatedTokens: number;
  /** Sum of known measurements, or null if any item is unmeasured. */
  measuredTokens: number | null;
  /** Budget minus estimated total; positive is remaining capacity. */
  estimatedMargin: number;
  /** Budget minus measured total, or null when the group is incomplete. */
  measuredMargin: number | null;
  status: EstimateBudgetCrossingStatus;
};

export type EstimateBudgetCrossingsSummary = {
  groups: EstimateBudgetGroupResult[];
  falseFits: number;
  falseOverflows: number;
  agreements: number;
  incomplete: number;
};

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

/**
 * Compare summed per-item estimates with measured totals at each supplied
 * budget. A group with any missing measurement is reported as incomplete and
 * is excluded from the crossing and agreement counts.
 */
export function summarizeEstimateBudgetCrossings(
  groups: readonly EstimateBudgetGroupInput[],
): EstimateBudgetCrossingsSummary {
  if (!Array.isArray(groups)) {
    throw new TypeError("Groups must be an array");
  }

  const results: EstimateBudgetGroupResult[] = [];
  let falseFits = 0;
  let falseOverflows = 0;
  let agreements = 0;
  let incomplete = 0;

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
    let measuredTotal = 0;

    for (const item of comparison.items) {
      estimatedTokens += item.estimatedTokens;
      if (item.status === "measured") measuredTotal += item.measuredTokens;
    }

    const measuredTokens =
      comparison.unknownCount === 0 ? normalizeZero(measuredTotal) : null;
    const estimatedMargin = normalizeZero(group.budgetTokens - estimatedTokens);
    const measuredMargin =
      measuredTokens === null
        ? null
        : normalizeZero(group.budgetTokens - measuredTokens);

    let status: EstimateBudgetCrossingStatus;
    if (measuredMargin === null) {
      status = "incomplete";
      incomplete += 1;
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
      budgetTokens: group.budgetTokens,
      itemCount: comparison.items.length,
      measuredCount: comparison.sampleCount,
      missingCount: comparison.unknownCount,
      estimatedTokens,
      measuredTokens,
      estimatedMargin,
      measuredMargin,
      status,
    });
  }

  return { groups: results, falseFits, falseOverflows, agreements, incomplete };
}

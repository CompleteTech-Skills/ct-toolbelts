/**
 * Read-only view explaining why dropping proposed items may still leave an
 * unattended load at or above the strong warning boundary (75).
 *
 * Uses a single snapshot of the context observation, separates previously
 * retained items from newly requested items, and preserves existing ordered
 * omission reasons from planUnattendedLoad. Never answers a waiting request,
 * calls a loader, or alters the threshold.
 */

import {
  calculateLoadScore,
  type LoadScore,
} from "../../core/src/load-score.ts";
import {
  planUnattendedLoad,
  type LeftOut,
  type LoadContext,
  type LoadPlan,
  type RequestedItem,
} from "../../core/src/smaller-load.ts";

export const STRONG_WARNING_BOUNDARY = 75 as const;

export type RetainedCostOutcome =
  | "baseline-at-limit"
  | "selection-at-limit"
  | "below-limit"
  | "unknown-capacity-waiting"
  | "unknown-capacity-go-ahead"
  | "refused";

export type RetainedCostComparison = {
  readonly itemCount: number;
  readonly tokensUsed: number;
  readonly retainedItemCount: number;
  readonly retainedTokens: number;
  readonly addedItemCount: number;
  readonly addedTokens: number;
  readonly score: LoadScore;
  readonly status: LoadPlan["status"];
};

export type SmallerLoadRetainedCostInput = {
  readonly requested: readonly RequestedItem[];
  readonly context: LoadContext;
  readonly chosenIds?: readonly string[];
};

export type SmallerLoadRetainedCostView = {
  readonly limit: 75;
  readonly outcome: RetainedCostOutcome;
  readonly contextCapacity: number | null;
  readonly baseline: LoadScore;
  readonly originalPlan: LoadPlan;
  readonly selectedPlan: LoadPlan;
  readonly original: RetainedCostComparison | null;
  readonly selected: RetainedCostComparison | null;
  readonly omitted: readonly LeftOut[];
  readonly droppedWithoutPlanReason: readonly RequestedItem[];
  readonly explanation: string;
  readonly lines: readonly string[];
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function stripUnsafe(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function compareBySize(a: RequestedItem, b: RequestedItem): number {
  if (b.tokens !== a.tokens) {
    return b.tokens - a.tokens;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function snapshotContext(context: LoadContext): LoadContext {
  const {
    alreadyLoaded,
    totalContext,
    freeContext,
    residentTokens,
    residentCount,
    multiplier,
  } = context;
  return {
    alreadyLoaded: alreadyLoaded.map((item) => ({ ...item })),
    ...(totalContext !== undefined ? { totalContext } : {}),
    ...(freeContext !== undefined ? { freeContext } : {}),
    ...(residentTokens !== undefined ? { residentTokens } : {}),
    ...(residentCount !== undefined ? { residentCount } : {}),
    ...(multiplier !== undefined ? { multiplier } : {}),
  };
}

function scoreBaseline(context: LoadContext): LoadScore {
  const { alreadyLoaded, ...scoreInput } = context;
  return calculateLoadScore({
    ...scoreInput,
    items: alreadyLoaded,
  });
}

function makeComparison(
  plan: LoadPlan,
  baseline: LoadScore,
): RetainedCostComparison | null {
  if (plan.status === "refused") {
    return null;
  }
  return {
    itemCount: plan.score.itemCount,
    tokensUsed: plan.score.tokensUsed,
    retainedItemCount: baseline.itemCount,
    retainedTokens: baseline.tokensUsed,
    addedItemCount: plan.score.itemCount - baseline.itemCount,
    addedTokens: plan.score.tokensUsed - baseline.tokensUsed,
    score: plan.score,
    status: plan.status,
  };
}

function formatScoreWithRounding(score: LoadScore): string {
  if (
    score.rawScore !== null &&
    score.display === String(STRONG_WARNING_BOUNDARY) &&
    score.rawScore < STRONG_WARNING_BOUNDARY
  ) {
    return `${score.display} (raw ${score.rawScore} rounds to ${STRONG_WARNING_BOUNDARY})`;
  }
  return score.display;
}

function formatComparisonLine(
  label: string,
  comparison: RetainedCostComparison,
): string {
  return `${label}: score ${formatScoreWithRounding(comparison.score)} (${comparison.status}) — ${comparison.retainedItemCount} retained (${comparison.retainedTokens} tokens) + ${comparison.addedItemCount} added (${comparison.addedTokens} tokens) = ${comparison.itemCount} items (${comparison.tokensUsed} tokens).`;
}

function buildOutcome(
  baseline: LoadScore,
  selectedPlan: LoadPlan,
): RetainedCostOutcome {
  if (selectedPlan.status === "refused") {
    return "refused";
  }
  if (baseline.contextCapacity === 0) {
    return "unknown-capacity-waiting";
  }
  if (baseline.contextCapacity === null) {
    return "unknown-capacity-go-ahead";
  }
  if (baseline.level === "strong-warning") {
    return "baseline-at-limit";
  }
  if (selectedPlan.status === "waiting") {
    return "selection-at-limit";
  }
  return "below-limit";
}

function buildExplanation(
  outcome: RetainedCostOutcome,
  baseline: LoadScore,
  selected: RetainedCostComparison | null,
  selectedPlan: LoadPlan,
  droppedCount: number,
): string {
  switch (outcome) {
    case "baseline-at-limit":
      return `Previously retained items alone already score ${formatScoreWithRounding(baseline)} (${baseline.itemCount} items, ${baseline.tokensUsed} tokens), which is already at or above ${STRONG_WARNING_BOUNDARY}. Dropping proposed items cannot bring this unattended load below ${STRONG_WARNING_BOUNDARY}; adding ${selected?.addedTokens ?? 0} tokens keeps the load at ${selected ? formatScoreWithRounding(selected.score) : baseline.display} and it still waits.`;
    case "selection-at-limit":
      return `Previously retained items score ${formatScoreWithRounding(baseline)} (${baseline.itemCount} items, ${baseline.tokensUsed} tokens), below ${STRONG_WARNING_BOUNDARY}, but adding ${selected?.addedItemCount ?? 0} proposed item(s) (${selected?.addedTokens ?? 0} tokens) yields score ${selected ? formatScoreWithRounding(selected.score) : "unknown"} (limit ${STRONG_WARNING_BOUNDARY}). Dropping ${droppedCount} other item(s) was not enough, so the unattended load still waits.`;
    case "below-limit":
      return `With ${baseline.itemCount} retained item(s) (${baseline.tokensUsed} tokens) and ${selected?.addedItemCount ?? 0} added item(s) (${selected?.addedTokens ?? 0} tokens), the selected load scores ${selected ? formatScoreWithRounding(selected.score) : "unknown"}, which is below ${STRONG_WARNING_BOUNDARY} and can go ahead.`;
    case "unknown-capacity-waiting":
      return `Context capacity is 0 (unknown), so previously retained items (${baseline.tokensUsed} tokens) and added items (${selected?.addedTokens ?? 0} tokens) cannot be scored. No smaller choice goes ahead and the unattended load still waits.`;
    case "unknown-capacity-go-ahead":
      return `Context capacity is unknown, so previously retained items (${baseline.tokensUsed} tokens) and added items (${selected?.addedTokens ?? 0} tokens) have an unknown score. The unattended load goes ahead.`;
    case "refused":
      return `Refused to plan the unattended load: ${selectedPlan.status === "refused" ? stripUnsafe(selectedPlan.reason) : "invalid request."}`;
  }
}

/**
 * Inspect the retained-item cost alongside the original request and chosen
 * subset using one context observation.
 */
export function inspectSmallerLoadRetainedCost(
  input: SmallerLoadRetainedCostInput,
): SmallerLoadRetainedCostView {
  const context = snapshotContext(input.context);
  const requested = input.requested.map((item) => ({ ...item }));
  const chosenIds =
    input.chosenIds === undefined ? undefined : [...input.chosenIds];

  const baseline = scoreBaseline(context);
  const originalPlan = planUnattendedLoad(requested, context);
  const selectedPlan =
    chosenIds === undefined
      ? originalPlan
      : planUnattendedLoad(requested, context, chosenIds);

  const original = makeComparison(originalPlan, baseline);
  const selected = makeComparison(selectedPlan, baseline);

  const omitted: LeftOut[] =
    selectedPlan.status === "go-ahead"
      ? selectedPlan.leftOut.map((entry) => ({ ...entry }))
      : [];

  let droppedWithoutPlanReason: RequestedItem[] = [];
  if (selectedPlan.status === "waiting" && chosenIds !== undefined) {
    const chosenSet = new Set(chosenIds);
    droppedWithoutPlanReason = requested
      .filter((item) => !chosenSet.has(item.id))
      .sort(compareBySize);
  }

  const outcome = buildOutcome(baseline, selectedPlan);
  const explanation = buildExplanation(
    outcome,
    baseline,
    selected,
    selectedPlan,
    droppedWithoutPlanReason.length,
  );

  const lines: string[] = [
    `Baseline (retained only): score ${formatScoreWithRounding(baseline)} — ${baseline.itemCount} items (${baseline.tokensUsed} tokens).`,
  ];
  if (original !== null) {
    lines.push(formatComparisonLine("Original request", original));
  } else if (originalPlan.status === "refused") {
    lines.push(
      `Original request: refused — ${stripUnsafe(originalPlan.reason)}`,
    );
  }
  if (selected !== null) {
    lines.push(formatComparisonLine("Selected load", selected));
  } else if (selectedPlan.status === "refused") {
    lines.push(`Selected load: refused — ${stripUnsafe(selectedPlan.reason)}`);
  }
  if (omitted.length > 0) {
    lines.push("Omitted items (plan order):");
    for (const entry of omitted) {
      lines.push(
        `- ${stripUnsafe(entry.name)} [${stripUnsafe(entry.id)}] (${entry.tokens} tokens): ${stripUnsafe(entry.reason)}`,
      );
    }
  } else if (droppedWithoutPlanReason.length > 0) {
    lines.push("Dropped from selection (by size):");
    for (const entry of droppedWithoutPlanReason) {
      lines.push(
        `- ${stripUnsafe(entry.name)} [${stripUnsafe(entry.id)}] (${entry.tokens} tokens)`,
      );
    }
  }

  return {
    limit: STRONG_WARNING_BOUNDARY,
    outcome,
    contextCapacity: baseline.contextCapacity,
    baseline,
    originalPlan,
    selectedPlan,
    original,
    selected,
    omitted,
    droppedWithoutPlanReason,
    explanation,
    lines,
  };
}

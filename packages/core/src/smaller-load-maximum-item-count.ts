import type { LoadScore } from "./load-score.ts";
import { DEFAULT_SCORE_SETTINGS } from "./score-settings.ts";
import {
  planUnattendedLoad,
  type LoadContext,
  type RequestedItem,
} from "./smaller-load.ts";

export type MaximumItemCountSummary =
  "none-fit" | "some-fit" | "all-fit" | "unknown";

export type SmallerLoadMaximumItemCount =
  | {
      status: "ok";
      summary: MaximumItemCountSummary;
      limit: number;
      count: number | null;
      sortedIds: string[];
      selectedIds: string[];
      score: LoadScore | null;
      rejectedAddition: {
        id: string;
        score: LoadScore;
        limit: number;
        reason: string;
      } | null;
      message: string;
    }
  | { status: "refused"; reason: string };

type RejectedAddition = {
  id: string;
  score: LoadScore;
  limit: number;
  reason: string;
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function safeLabel(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function compareBySize(a: RequestedItem, b: RequestedItem): number {
  if (a.tokens !== b.tokens) return a.tokens - b.tokens;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function resultMessage(
  summary: MaximumItemCountSummary,
  count: number | null,
  total: number,
  rejectedAddition: RejectedAddition | null,
): string {
  if (summary === "unknown") {
    return "Context capacity is unknown, so the number of items that fit together cannot be determined.";
  }
  if (summary === "none-fit") {
    return `Nothing fits below the unattended limit. ${rejectedAddition?.reason ?? "The smallest choice still waits."} The waiting request is unchanged. Do not confirm or load items for the user.`;
  }
  if (summary === "all-fit") {
    return `All ${total} requested items fit below the unattended limit. The waiting request is unchanged. Do not confirm or load items for the user.`;
  }
  return `${count} of ${total} requested items fit together below the unattended limit. ${rejectedAddition?.reason ?? ""} The waiting request is unchanged. Do not confirm or load items for the user.`;
}

/**
 * Find the largest smallest-first prefix that can proceed unattended.
 * This reports a possible choice only; it does not alter or confirm the
 * original waiting request and never loads any item.
 */
export function evaluateSmallerLoadMaximumItemCount(
  requested: readonly RequestedItem[],
  context: LoadContext,
): SmallerLoadMaximumItemCount {
  // Validate every item, including those beyond the first waiting prefix.
  const fullPlan = planUnattendedLoad(requested, context);
  if (fullPlan.status === "refused") return fullPlan;

  const ordered = requested.map((item) => ({ ...item })).sort(compareBySize);
  const sortedIds = ordered.map((item) => item.id);
  const limit =
    fullPlan.status === "waiting"
      ? fullPlan.limit
      : (context.settings?.strongWarning ??
        DEFAULT_SCORE_SETTINGS.strongWarning);
  if (
    fullPlan.score.contextCapacity === null ||
    fullPlan.score.contextCapacity === 0
  ) {
    // Unknown capacity reports the smallest choice's score, even at zero.
    const firstPlan =
      ordered.length === 1
        ? fullPlan
        : planUnattendedLoad([ordered[0]], context);
    if (firstPlan.status === "refused") return firstPlan;
    return {
      status: "ok",
      summary: "unknown",
      limit,
      count: null,
      sortedIds,
      selectedIds: [],
      score: firstPlan.score,
      rejectedAddition: null,
      message: resultMessage("unknown", null, ordered.length, null),
    };
  }

  let count = 0;
  let score: LoadScore | null = null;
  let rejectedAddition: RejectedAddition | null = null;
  if (fullPlan.status === "go-ahead") {
    count = ordered.length;
    score = fullPlan.score;
  } else {
    // Adding an item cannot lower the displayed score with fixed context.
    // Keep both boundary scores until the waiting prefix is one item longer.
    let waitingCount = ordered.length;
    let waitingScore = fullPlan.score;
    while (waitingCount - count > 1) {
      const middle = Math.floor((count + waitingCount) / 2);
      const plan = planUnattendedLoad(ordered.slice(0, middle), context);
      if (plan.status === "refused") return plan;
      if (plan.status === "waiting") {
        waitingCount = middle;
        waitingScore = plan.score;
      } else {
        count = middle;
        score = plan.score;
      }
    }

    const item = ordered[count];
    rejectedAddition = {
      id: item.id,
      score: waitingScore,
      limit,
      reason: `Adding ${safeLabel(item.name)} [${safeLabel(item.id)}] yields displayed score ${waitingScore.display} (limit ${limit}), so that addition still waits.`,
    };
  }

  const selected = new Set(sortedIds.slice(0, count));
  const summary: MaximumItemCountSummary =
    count === 0
      ? "none-fit"
      : count === ordered.length
        ? "all-fit"
        : "some-fit";
  return {
    status: "ok",
    summary,
    limit,
    count,
    sortedIds,
    selectedIds: requested
      .filter((item) => selected.has(item.id))
      .map((item) => item.id),
    score,
    rejectedAddition,
    message: resultMessage(summary, count, ordered.length, rejectedAddition),
  };
}

import type { LoadScore } from "./load-score.ts";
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

const DEFAULT_LIMIT = 75;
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
  const ordered = requested.map((item) => ({ ...item })).sort(compareBySize);
  const sortedIds = ordered.map((item) => item.id);
  const firstPlan = planUnattendedLoad(
    requested,
    context,
    ordered.length > 0 ? [ordered[0].id] : undefined,
  );
  if (firstPlan.status === "refused") {
    return { status: "refused", reason: firstPlan.reason };
  }

  const limit =
    firstPlan.status === "waiting"
      ? firstPlan.limit
      : (context.settings?.strongWarning ?? DEFAULT_LIMIT);
  if (
    firstPlan.score.contextCapacity === null ||
    firstPlan.score.contextCapacity === 0
  ) {
    return {
      status: "ok",
      summary: "unknown",
      limit,
      count: null,
      sortedIds,
      selectedIds: [],
      score: { ...firstPlan.score },
      rejectedAddition: null,
      message: resultMessage("unknown", null, ordered.length, null),
    };
  }

  const selectedIds: string[] = [];
  let score: LoadScore | null = null;
  let rejectedAddition: RejectedAddition | null = null;

  for (const item of ordered) {
    const candidateIds = [...selectedIds, item.id];
    const plan = planUnattendedLoad(requested, context, candidateIds);
    if (plan.status === "refused") {
      return { status: "refused", reason: plan.reason };
    }
    if (plan.status === "waiting") {
      const activeLimit = plan.limit;
      rejectedAddition = {
        id: item.id,
        score: { ...plan.score },
        limit: activeLimit,
        reason: `Adding ${safeLabel(item.name)} [${safeLabel(item.id)}] yields displayed score ${plan.score.display} (limit ${activeLimit}), so that addition still waits.`,
      };
      break;
    }
    selectedIds.push(item.id);
    score = { ...plan.score };
  }

  const summary: MaximumItemCountSummary =
    selectedIds.length === 0
      ? "none-fit"
      : selectedIds.length === ordered.length
        ? "all-fit"
        : "some-fit";
  return {
    status: "ok",
    summary,
    limit,
    count: selectedIds.length,
    sortedIds,
    selectedIds: requested
      .filter((item) => selectedIds.includes(item.id))
      .map((item) => item.id),
    score,
    rejectedAddition,
    message: resultMessage(
      summary,
      selectedIds.length,
      ordered.length,
      rejectedAddition,
    ),
  };
}

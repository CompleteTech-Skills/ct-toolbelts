import { type LoadScore } from "./load-score.ts";
import {
  planUnattendedLoad,
  type LoadContext,
  type RequestedItem,
} from "./smaller-load.ts";

export type SingleItemOutcome = "below-limit" | "still-waiting" | "unknown";

export type SingleItemFeasibility = {
  id: string;
  name: string;
  kind: RequestedItem["kind"];
  tokens: number;
  ambiguousName: boolean;
  outcome: SingleItemOutcome;
  planStatus: "go-ahead" | "waiting";
  score: LoadScore;
  reason: string;
};

export type SmallerLoadFeasibilitySummary =
  "none-fit" | "some-fit" | "all-fit" | "unknown";

export type SmallerLoadFeasibility =
  | {
      status: "ok";
      summary: SmallerLoadFeasibilitySummary;
      limit: number;
      fullLoadStatus: "go-ahead" | "waiting";
      fullLoadScore: LoadScore;
      items: SingleItemFeasibility[];
      belowLimit: SingleItemFeasibility[];
      stillWaiting: SingleItemFeasibility[];
      unknown: SingleItemFeasibility[];
      message: string;
    }
  | { status: "refused"; reason: string };

const DEFAULT_LIMIT = 75;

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

function escapeLabelDelimiters(value: string): string {
  return value.replace(/[\\[\]]/gu, "\\$&");
}

function formatItemLabel(
  item: Pick<SingleItemFeasibility, "id" | "name" | "ambiguousName">,
): string {
  const safeName = escapeLabelDelimiters(stripUnsafe(item.name));
  if (!item.ambiguousName) return safeName;

  // Escape backslashes first to distinguish a literal \u202e from U+202E.
  const displayId = escapeLabelDelimiters(item.id).replace(
    unsafeTextPattern,
    (char) => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"),
  );
  return `${safeName} [${displayId}]`;
}

function classifySingleItem(
  score: LoadScore,
  planStatus: "go-ahead" | "waiting",
  limit: number,
): { outcome: SingleItemOutcome; reason: string } {
  if (score.contextCapacity === null) {
    return {
      outcome: "unknown",
      reason: `Context capacity is missing, so whether this item alone falls below limit ${limit} cannot be determined.`,
    };
  }
  if (score.contextCapacity === 0) {
    return {
      outcome: "unknown",
      reason: `Context capacity is unavailable (0), so this item alone still waits and cannot be evaluated against limit ${limit}.`,
    };
  }
  if (planStatus === "waiting" || score.level === "strong-warning") {
    return {
      outcome: "still-waiting",
      reason: `Alone this item scores ${score.display} (limit ${limit}), so the unattended load would still wait.`,
    };
  }
  return {
    outcome: "below-limit",
    reason: `Alone this item scores ${score.display} (limit ${limit}), below the limit.`,
  };
}

function buildMessage(
  summary: SmallerLoadFeasibilitySummary,
  limit: number,
  fullLoadStatus: "go-ahead" | "waiting",
  fullLoadScore: LoadScore,
  belowLimit: readonly SingleItemFeasibility[],
  stillWaiting: readonly SingleItemFeasibility[],
  unknown: readonly SingleItemFeasibility[],
): string {
  const lines: string[] = [];

  if (summary === "unknown") {
    const hasZeroCapacity = unknown.some(
      (entry) => entry.score.contextCapacity === 0,
    );
    lines.push(
      hasZeroCapacity
        ? `Context capacity is unavailable (0), so no single choice can be evaluated against limit ${limit}.`
        : `Context capacity is missing, so no single choice can be checked against limit ${limit}.`,
    );
    if (fullLoadStatus === "waiting") {
      lines.push(
        "The waiting request is unchanged. Do not confirm it for the user.",
      );
    }
    lines.push("Single choices (by size):");
    for (const entry of unknown) {
      lines.push(
        `- ${formatItemLabel(entry)} (${entry.tokens} tokens): unknown`,
      );
    }
    return lines.join("\n");
  }

  if (summary === "none-fit") {
    const smallest = stillWaiting[stillWaiting.length - 1];
    lines.push(
      `Even the smallest individual choice (${formatItemLabel(smallest)}, ${smallest.tokens} tokens, score ${smallest.score.display}) would still leave the unattended load waiting (limit ${limit}).`,
    );
    lines.push(
      "The waiting request is unchanged. Do not confirm it for the user.",
    );
    lines.push("Still waiting alone (by size):");
    for (const entry of stillWaiting) {
      lines.push(
        `- ${formatItemLabel(entry)} (${entry.tokens} tokens): score ${entry.score.display}`,
      );
    }
    return lines.join("\n");
  }

  if (summary === "all-fit") {
    lines.push(
      `Every requested item falls below limit ${limit} when evaluated alone (full load score ${fullLoadScore.display}).`,
    );
    lines.push(
      "Each item was checked on its own; individually feasible items may not fit together.",
    );
  } else {
    lines.push(
      `${belowLimit.length} single choice${belowLimit.length === 1 ? "" : "s"} fall${belowLimit.length === 1 ? "s" : ""} below limit ${limit}, and ${stillWaiting.length} still wait${stillWaiting.length === 1 ? "s" : ""}.`,
    );
    if (belowLimit.length > 1) {
      lines.push(
        "Each item was checked on its own; individually feasible items may not fit together.",
      );
    } else {
      lines.push("Each item was checked on its own against the same context.");
    }
  }

  if (fullLoadStatus === "waiting") {
    lines.push(
      "The waiting request is unchanged. Do not confirm it for the user.",
    );
  }

  if (belowLimit.length > 0) {
    lines.push("Below limit alone (by size):");
    for (const entry of belowLimit) {
      lines.push(
        `- ${formatItemLabel(entry)} (${entry.tokens} tokens): score ${entry.score.display}`,
      );
    }
  }

  if (stillWaiting.length > 0) {
    lines.push("Still waiting alone (by size):");
    for (const entry of stillWaiting) {
      lines.push(
        `- ${formatItemLabel(entry)} (${entry.tokens} tokens): score ${entry.score.display}`,
      );
    }
  }

  return lines.join("\n");
}

/**
 * Evaluate each requested item individually with `planUnattendedLoad` against
 * the same context, reporting which single choices fall below the limit, which
 * still wait, and when a missing measurement prevents an answer.
 *
 * Labels escape IDs for display. Use the original item IDs for selection.
 * Returns information only. Never confirms, modifies a waiting request, or
 * triggers loading.
 */
export function evaluateSmallerLoadFeasibility(
  requested: readonly RequestedItem[],
  context: LoadContext,
): SmallerLoadFeasibility {
  const fullPlan = planUnattendedLoad(requested, context);
  if (fullPlan.status === "refused") {
    return { status: "refused", reason: fullPlan.reason };
  }

  const limit =
    fullPlan.status === "waiting"
      ? fullPlan.limit
      : (context.settings?.strongWarning ?? DEFAULT_LIMIT);

  const nameCounts = new Map<string, number>();
  for (const item of requested) {
    const safeName = stripUnsafe(item.name);
    nameCounts.set(safeName, (nameCounts.get(safeName) ?? 0) + 1);
  }

  const bySize = requested.map((item) => ({ ...item })).sort(compareBySize);
  const items: SingleItemFeasibility[] = [];

  for (const item of bySize) {
    const singlePlan = planUnattendedLoad(requested, context, [item.id]);
    if (singlePlan.status === "refused") {
      return { status: "refused", reason: singlePlan.reason };
    }
    const { outcome, reason } = classifySingleItem(
      singlePlan.score,
      singlePlan.status,
      limit,
    );
    items.push({
      id: item.id,
      name: item.name,
      kind: item.kind,
      tokens: item.tokens,
      ambiguousName: (nameCounts.get(stripUnsafe(item.name)) ?? 0) > 1,
      outcome,
      planStatus: singlePlan.status,
      score: { ...singlePlan.score },
      reason,
    });
  }

  const belowLimit = items.filter((entry) => entry.outcome === "below-limit");
  const stillWaiting = items.filter(
    (entry) => entry.outcome === "still-waiting",
  );
  const unknown = items.filter((entry) => entry.outcome === "unknown");

  let summary: SmallerLoadFeasibilitySummary;
  if (unknown.length > 0) {
    summary = "unknown";
  } else if (belowLimit.length === 0) {
    summary = "none-fit";
  } else if (stillWaiting.length === 0) {
    summary = "all-fit";
  } else {
    summary = "some-fit";
  }

  const message = buildMessage(
    summary,
    limit,
    fullPlan.status,
    fullPlan.score,
    belowLimit,
    stillWaiting,
    unknown,
  );

  return {
    status: "ok",
    summary,
    limit,
    fullLoadStatus: fullPlan.status,
    fullLoadScore: { ...fullPlan.score },
    items,
    belowLimit,
    stillWaiting,
    unknown,
    message,
  };
}

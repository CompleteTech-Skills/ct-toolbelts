/** Review the prepared and unavailable remainder of a partial belt load. */

import { createHash } from "node:crypto";
import type { ItemFailure } from "../../server/src/belt-load.ts";
import type { LoadedItem } from "../../server/src/session-state.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const PARTIAL_BELT_REVIEW_ACTION = "partial-belt-review";

export type PartialBeltReview = {
  reviewId: string;
  ready: readonly LoadedItem[];
  failures: readonly ItemFailure[];
};

export type PartialBeltReviewResult =
  | { status: "keep"; reviewId: string; ready: LoadedItem[] }
  | { status: "cancelled"; reviewId: string }
  | { status: "unanswered"; reviewId: string }
  | { status: "stale"; reviewId: string };

function cleanText(value: string): string {
  return value.replace(
    /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu,
    "",
  );
}

function identity(
  review: Pick<PartialBeltReview, "ready" | "failures">,
): string {
  return createHash("sha256")
    .update(JSON.stringify({ ready: review.ready, failures: review.failures }))
    .digest("hex");
}

/** Bind the decision to every prepared item and each failure reason/status. */
export function createPartialBeltReview(
  ready: readonly LoadedItem[],
  failures: readonly ItemFailure[],
): PartialBeltReview {
  const snapshot = { ready: [...ready], failures: [...failures] };
  return { ...snapshot, reviewId: identity(snapshot) };
}

function preparedLabel(item: LoadedItem): string {
  return item.kind === "tool" ? `${item.server}/${item.name}` : item.name;
}

function itemList(items: readonly LoadedItem[]): ViewNode {
  return el(
    "ul",
    {},
    ...items.map((item) => el("li", {}, cleanText(preparedLabel(item)))),
  );
}

/** Render a review without performing preparation, approval, or execution. */
export function partialBeltReviewView(review: PartialBeltReview): PickerView {
  const body: ViewNode[] = [
    el("p", {}, "Review what is prepared and what could not be prepared."),
    el("h2", {}, "Prepared skills"),
  ];
  const skills = review.ready.filter((item) => item.kind === "skill");
  const tools = review.ready.filter((item) => item.kind === "tool");
  body.push(skills.length > 0 ? itemList(skills) : el("p", {}, "None."));
  body.push(el("h2", {}, "Prepared tools (server/tool)"));
  body.push(tools.length > 0 ? itemList(tools) : el("p", {}, "None."));
  body.push(el("h2", {}, "Failed or waiting"));
  body.push(
    review.failures.length > 0
      ? el(
          "ul",
          {},
          ...review.failures.map((failure) =>
            el(
              "li",
              {},
              el(
                "strong",
                {},
                `${cleanText(failure.label)} (${failure.status})`,
              ),
              `: ${cleanText(failure.reason)}`,
            ),
          ),
        )
      : el("p", {}, "None."),
  );
  body.push(
    actionForm(
      PARTIAL_BELT_REVIEW_ACTION,
      { reviewId: review.reviewId, choice: "keep" },
      el("button", { type: "submit" }, "Keep prepared items"),
    ),
    actionForm(
      PARTIAL_BELT_REVIEW_ACTION,
      { reviewId: review.reviewId, choice: "cancel" },
      el("button", { type: "submit" }, "Cancel"),
    ),
  );
  return {
    title: "Review partial belt load",
    body,
    announcement: `${skills.length} prepared skills, ${tools.length} prepared tools, ${review.failures.length} failed or waiting. Choose keep or cancel.`,
  };
}

/** An absent or malformed action remains unanswered; changed evidence is stale. */
export function readPartialBeltReviewAction(
  values: ActionValues,
  current: PartialBeltReview,
): PartialBeltReviewResult {
  const action = values.action?.length === 1 ? values.action[0] : undefined;
  const reviewId =
    values.reviewId?.length === 1 ? values.reviewId[0] : undefined;
  const choice = values.choice?.length === 1 ? values.choice[0] : undefined;
  if (
    action !== PARTIAL_BELT_REVIEW_ACTION ||
    (choice !== "keep" && choice !== "cancel")
  ) {
    return { status: "unanswered", reviewId: current.reviewId };
  }
  if (reviewId !== current.reviewId || identity(current) !== current.reviewId) {
    return { status: "stale", reviewId: current.reviewId };
  }
  return choice === "keep"
    ? { status: "keep", reviewId: current.reviewId, ready: [...current.ready] }
    : { status: "cancelled", reviewId: current.reviewId };
}

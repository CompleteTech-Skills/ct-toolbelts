/** Reconcile proposed server requests across independent local import reviews. */

import {
  planServerOffers,
  type KnownServer,
  type OfferServer,
  type ServerOffer,
  type ServerPlan,
} from "../../core/src/missing-server-offer.ts";

export type ParallelServerImportReview = {
  /** Stable identity for the file review; decisions are deliberately not accepted here. */
  readonly reviewId: string;
  readonly items: readonly ParallelServerImportItem[];
};

export type ParallelServerImportItem =
  | (OfferServer & { readonly kind: "tool" })
  | {
      readonly kind: "skill";
      readonly name: string;
      readonly repo: string;
      readonly path: string;
      readonly commit: string;
    };

export type ParallelServerImportEntry = {
  readonly position: number;
  readonly server: string;
  readonly tools: readonly string[];
  readonly status: "present" | "offer" | "blocked";
  readonly offer?: ServerOffer;
  readonly reason?: ServerPlan["blocked"][number]["reason"];
};

export type ParallelServerImportComparison = {
  readonly left: { readonly reviewId: string; readonly position: number };
  readonly right: { readonly reviewId: string; readonly position: number };
  readonly relation:
    | "identical-request"
    | "same-name-different-origin"
    | "unknown-origin"
    | "disjoint-requests";
  readonly leftTools: readonly string[];
  readonly rightTools: readonly string[];
};

export type ParallelServerImportReviewResult = {
  readonly reviewId: string;
  readonly plan: ServerPlan;
  readonly entries: readonly ParallelServerImportEntry[];
};

export type ParallelServerImportResult = {
  readonly reviews: readonly ParallelServerImportReviewResult[];
  readonly comparisons: readonly ParallelServerImportComparison[];
};

function requestIdentity(item: OfferServer): string | undefined {
  if (
    planServerOffers([item], []).blocked.some(
      ({ reason }) => reason === "bad-address",
    )
  )
    return undefined;
  if (item.package !== undefined) return `package:${item.package}`;
  if (item.url !== undefined) {
    try {
      return `url:${new URL(item.url).href}`;
    } catch {
      return `url:${item.url}`;
    }
  }
  return undefined;
}

function planReview(
  review: ParallelServerImportReview,
  known: readonly KnownServer[],
): ParallelServerImportReviewResult {
  const plan: ServerPlan = { present: [], offers: [], blocked: [] };
  const entries: ParallelServerImportEntry[] = [];
  review.items.forEach((item, index) => {
    if (item.kind !== "tool") return;
    const itemPlan = planServerOffers([item], known);
    plan.present.push(...itemPlan.present);
    plan.offers.push(...itemPlan.offers);
    plan.blocked.push(...itemPlan.blocked);
    const offer = itemPlan.offers[0];
    if (offer !== undefined) {
      entries.push({
        position: index + 1,
        server: item.server,
        tools: item.tools.map((tool) => tool.name),
        status: "offer",
        offer,
      });
      return;
    }
    const blocked = itemPlan.blocked[0];
    if (blocked !== undefined) {
      entries.push({
        position: index + 1,
        server: item.server,
        tools: item.tools.map((tool) => tool.name),
        status: "blocked",
        reason: blocked.reason,
      });
      return;
    }
    entries.push({
      position: index + 1,
      server: item.server,
      tools: item.tools.map((tool) => tool.name),
      status: "present",
    });
  });
  return { reviewId: review.reviewId, plan, entries };
}

/**
 * Plan every open file against the same inventory and compare its original
 * positions. Re-running with a fresh inventory recomputes all open plans; no
 * choice from one review can be carried into another.
 */
export function reconcileParallelServerImports(
  reviews: readonly ParallelServerImportReview[],
  known: readonly KnownServer[],
): ParallelServerImportResult {
  const planned = reviews.map((review) => planReview(review, known));
  const comparisons: ParallelServerImportComparison[] = [];

  for (let leftIndex = 0; leftIndex < planned.length; leftIndex++) {
    const leftReview = planned[leftIndex];
    for (
      let rightIndex = leftIndex + 1;
      rightIndex < planned.length;
      rightIndex++
    ) {
      const rightReview = planned[rightIndex];
      const leftItems = reviews[leftIndex].items;
      const rightItems = reviews[rightIndex].items;
      for (const left of leftReview.entries) {
        for (const right of rightReview.entries) {
          const leftItem = leftItems[left.position - 1];
          const rightItem = rightItems[right.position - 1];
          let relation: ParallelServerImportComparison["relation"];
          if (left.server !== right.server) {
            relation = "disjoint-requests";
          } else if (leftItem.kind !== "tool" || rightItem.kind !== "tool") {
            relation = "same-name-different-origin";
          } else {
            const leftIdentity = requestIdentity(leftItem);
            const rightIdentity = requestIdentity(rightItem);
            relation =
              leftIdentity === undefined || rightIdentity === undefined
                ? "unknown-origin"
                : leftIdentity === rightIdentity
                  ? "identical-request"
                  : "same-name-different-origin";
          }
          comparisons.push({
            left: { reviewId: leftReview.reviewId, position: left.position },
            right: { reviewId: rightReview.reviewId, position: right.position },
            relation,
            leftTools: left.tools,
            rightTools: right.tools,
          });
        }
      }
    }
  }
  return { reviews: planned, comparisons };
}

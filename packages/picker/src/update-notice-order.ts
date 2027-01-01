import type { UpdateNotice } from "../../core/src/update-notice.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

export type UpdateNoticeReviewItem = {
  readonly id: string;
  readonly kind: "skill" | "tool";
  readonly name: string;
  readonly version: string;
};

/** A notice paired with the stable item ID from its review binding. */
export type BoundUpdateNotice = {
  readonly itemId: string;
  readonly notice: UpdateNotice;
};

export type OrderedUpdateNotice = {
  readonly item: UpdateNoticeReviewItem;
  readonly notice: UpdateNotice;
};

export type UpdateNoticeOrder = {
  readonly ordered: readonly OrderedUpdateNotice[];
  readonly unmatched: readonly BoundUpdateNotice[];
};

/** Order notices by their exact bound review item, independent of arrival order. */
export function orderUpdateNotices(
  review: readonly UpdateNoticeReviewItem[],
  arrivals: readonly BoundUpdateNotice[],
): UpdateNoticeOrder {
  const rows = new Map<string, UpdateNoticeReviewItem[]>();
  for (const item of review) {
    const matches = rows.get(item.id) ?? [];
    matches.push(item);
    rows.set(item.id, matches);
  }

  const notices = new Map<string, BoundUpdateNotice[]>();
  for (const entry of arrivals) {
    const matches = notices.get(entry.itemId) ?? [];
    matches.push(entry);
    notices.set(entry.itemId, matches);
  }

  const ordered: OrderedUpdateNotice[] = [];
  const matchedEntries = new Set<BoundUpdateNotice>();
  for (const item of review) {
    const itemRows = rows.get(item.id) ?? [];
    const itemNotices = notices.get(item.id) ?? [];
    if (
      itemRows.length !== 1 ||
      itemNotices.length !== 1 ||
      itemNotices[0].notice.kind !== item.kind ||
      itemNotices[0].notice.name !== item.name ||
      itemNotices[0].notice.currentVersion !== item.version
    ) {
      continue;
    }
    ordered.push(Object.freeze({ item, notice: itemNotices[0].notice }));
    matchedEntries.add(itemNotices[0]);
  }

  return Object.freeze({
    ordered: Object.freeze(ordered),
    unmatched: Object.freeze(
      arrivals.filter((entry) => !matchedEntries.has(entry)),
    ),
  });
}

function noticeText(notice: UpdateNotice): ViewNode[] {
  const identity =
    notice.kind === "tool" && notice.server !== null
      ? `${notice.name} on server ${notice.server}`
      : notice.name;
  const nodes: ViewNode[] = [
    el("strong", {}, `${notice.kind}: ${identity}`),
    ` — Previous version: `,
    el("code", {}, notice.previousVersion),
    "; current version: ",
    el("code", {}, notice.currentVersion),
    ".",
  ];
  if (notice.changesUrl !== null) {
    nodes.push(" ", el("a", { href: notice.changesUrl }, "Compare versions"));
  }
  if (notice.changedFields.length > 0) {
    nodes.push(` Changed fields: ${notice.changedFields.join(", ")}.`);
  }
  return nodes;
}

/** Render bound warnings beside review rows and unmatched notices separately. */
export function updateNoticeOrderSection(
  review: readonly UpdateNoticeReviewItem[],
  arrivals: readonly BoundUpdateNotice[],
): ViewElement | null {
  const result = orderUpdateNotices(review, arrivals);
  if (result.ordered.length === 0 && result.unmatched.length === 0) return null;

  const orderedById = new Map(
    result.ordered.map((entry) => [entry.item.id, entry.notice]),
  );
  const body: ViewNode[] = [el("h2", {}, "Updates covered by your approval")];
  if (review.length > 0) {
    body.push(
      el(
        "ol",
        {},
        ...review.map((item) => {
          const notice = orderedById.get(item.id);
          return el(
            "li",
            {},
            el("strong", {}, `${item.kind}: ${item.name}`),
            ` (${item.id})`,
            ...(notice === undefined
              ? []
              : [el("p", {}, ...noticeText(notice))]),
          );
        }),
      ),
    );
  }
  if (result.unmatched.length > 0) {
    body.push(
      el("h3", {}, "Unmatched update notices"),
      el(
        "ul",
        {},
        ...result.unmatched.map(({ itemId, notice }) =>
          el("li", {}, `Bound item ${itemId}: `, ...noticeText(notice)),
        ),
      ),
    );
  }
  return el("section", {}, ...body);
}

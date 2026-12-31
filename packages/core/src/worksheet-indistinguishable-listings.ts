import type {
  CategoryReviewItem,
  CategoryReviewWorksheetPair,
} from "./category-review-worksheet.ts";

export type IndistinguishableVisibleRow = {
  name: string;
  description?: string;
  ids: string[];
};

export type WithinReviewerCategoryDisagreement = IndistinguishableVisibleRow & {
  reviewer: "reviewer-1" | "reviewer-2";
  choices: { category: CategoryReviewItem["category"]; ids: string[] }[];
};

export type BetweenReviewerCategoryDisagreement =
  IndistinguishableVisibleRow & {
    entryId: string;
    reviewer1Category: CategoryReviewItem["category"];
    reviewer2Category: CategoryReviewItem["category"];
  };

export type WorksheetIndistinguishableListingsReport = {
  indistinguishableRows: IndistinguishableVisibleRow[];
  withinReviewerDisagreements: WithinReviewerCategoryDisagreement[];
  betweenReviewerDisagreements: BetweenReviewerCategoryDisagreement[];
};

const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function visibleKey(item: CategoryReviewItem): string {
  return JSON.stringify([
    item.name,
    Object.hasOwn(item, "description"),
    item.description,
  ]);
}

function visibleRow(
  items: readonly CategoryReviewItem[],
): IndistinguishableVisibleRow {
  const first = items[0];
  const result: IndistinguishableVisibleRow = {
    name: first.name,
    ids: items.map((item) => item.id).sort(compareText),
  };
  if (Object.hasOwn(first, "description")) {
    result.description = first.description;
  }
  return result;
}

function groupRows(
  items: readonly CategoryReviewItem[],
): Map<string, CategoryReviewItem[]> {
  const groups = new Map<string, CategoryReviewItem[]>();
  for (const item of items) {
    const key = visibleKey(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

function compareVisibleRows(
  left: IndistinguishableVisibleRow,
  right: IndistinguishableVisibleRow,
): number {
  return (
    compareText(left.name, right.name) ||
    Number(Object.hasOwn(left, "description")) -
      Number(Object.hasOwn(right, "description")) ||
    compareText(left.description ?? "", right.description ?? "") ||
    compareText(left.ids[0] ?? "", right.ids[0] ?? "")
  );
}

/**
 * Finds worksheet entries with identical visible names and descriptions, then
 * reports category disagreements within each reviewer separately from
 * disagreements between reviewers. IDs and visible rows are order independent.
 */
export function auditWorksheetIndistinguishableListings(
  worksheet: CategoryReviewWorksheetPair,
): WorksheetIndistinguishableListingsReport {
  const firstItems = worksheet.reviewers.reviewer1.items;
  const secondItems = worksheet.reviewers.reviewer2.items;
  const grouped = groupRows(firstItems);
  const indistinguishableRows: IndistinguishableVisibleRow[] = [];
  const withinReviewerDisagreements: WithinReviewerCategoryDisagreement[] = [];

  for (const group of grouped.values()) {
    if (group.length < 2) continue;
    const visible = visibleRow(group);
    indistinguishableRows.push(visible);

    for (const [reviewer, items] of [
      ["reviewer-1", group],
      [
        "reviewer-2",
        secondItems.filter((item) =>
          group.some((candidate) => candidate.id === item.id),
        ),
      ],
    ] as const) {
      const choices = new Map<CategoryReviewItem["category"], string[]>();
      for (const item of items) {
        const ids = choices.get(item.category);
        if (ids) ids.push(item.id);
        else choices.set(item.category, [item.id]);
      }
      if (choices.size > 1) {
        withinReviewerDisagreements.push({
          ...visible,
          reviewer,
          choices: [...choices]
            .sort(([left], [right]) => compareText(left, right))
            .map(([category, ids]) => ({
              category,
              ids: ids.sort(compareText),
            })),
        });
      }
    }
  }

  const secondById = new Map(secondItems.map((item) => [item.id, item]));
  const betweenReviewerDisagreements: BetweenReviewerCategoryDisagreement[] =
    [];
  for (const firstGroup of grouped.values()) {
    if (firstGroup.length < 2) continue;
    for (const first of firstGroup) {
      const second = secondById.get(first.id);
      if (!second || first.category === second.category) continue;
      betweenReviewerDisagreements.push({
        ...visibleRow(firstGroup),
        entryId: first.id,
        reviewer1Category: first.category,
        reviewer2Category: second.category,
      });
    }
  }

  indistinguishableRows.sort(compareVisibleRows);
  withinReviewerDisagreements.sort(
    (left, right) =>
      compareVisibleRows(left, right) ||
      compareText(left.reviewer, right.reviewer),
  );
  betweenReviewerDisagreements.sort(
    (left, right) =>
      compareVisibleRows(left, right) ||
      compareText(left.entryId, right.entryId),
  );

  return {
    indistinguishableRows,
    withinReviewerDisagreements,
    betweenReviewerDisagreements,
  };
}

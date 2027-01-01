import type { PickerView, ViewElement, ViewNode } from "./picker-view.ts";
import {
  retainedAnnouncement,
  retainedSection,
  type NewSessionSupport,
  type RetainedItem,
} from "./retained-items.ts";
import { searchView, type ResultRow, type SearchState } from "./search-view.ts";

export type RetainedSearchSnapshot = {
  readonly staying: readonly RetainedItem[];
};

export type ResultToUsageIds =
  ReadonlyMap<string, string> | Readonly<Record<string, string>>;

export type RetainedSearchBadge = {
  readonly index: number;
  readonly resultId: string;
  readonly usageId: string;
  readonly item: RetainedItem;
};

export type RetainedSearchViewOptions = {
  readonly searchState: SearchState;
  readonly retainedSnapshot: RetainedSearchSnapshot;
  readonly resultToUsageIds: ResultToUsageIds;
  readonly newSession: NewSessionSupport;
};

export type RetainedSearchViewResult = {
  readonly view: PickerView;
  readonly matched: readonly RetainedSearchBadge[];
  readonly retainedItems: readonly RetainedItem[];
};

function isViewElement(node: ViewNode): node is ViewElement {
  return typeof node !== "string";
}

function isUsageIdMap(
  mapping: ResultToUsageIds,
): mapping is ReadonlyMap<string, string> {
  return mapping instanceof Map;
}

function lookupUsageId(
  mapping: ResultToUsageIds,
  resultId: string,
): string | undefined {
  const value = isUsageIdMap(mapping)
    ? mapping.get(resultId)
    : Object.hasOwn(mapping, resultId)
      ? mapping[resultId]
      : undefined;
  return typeof value === "string" && value !== "" ? value : undefined;
}

function indexRetainedItems(
  items: readonly RetainedItem[],
): Map<string, RetainedItem> {
  const byId = new Map<string, RetainedItem>();
  for (const item of items) {
    if (!Number.isFinite(item.tokens) || item.tokens < 0) {
      throw new RangeError("Item tokens must be a finite, non-negative number");
    }
    if (byId.has(item.id)) {
      throw new RangeError(`Repeated item id: ${item.id}`);
    }
    byId.set(item.id, { ...item });
  }
  return byId;
}

function retainedBadgeElement(index: number, item: RetainedItem): ViewElement {
  return {
    tag: "p",
    attrs: { id: `result-retained-${index}` },
    children: [
      {
        tag: "strong",
        attrs: {},
        children: ["Unloaded, still in context"],
      },
      ` (about ${item.tokens} tokens estimate)`,
    ],
  };
}

function describeRetainedCheckbox(
  node: ViewNode,
  checkboxId: string,
  badgeId: string,
): ViewNode {
  if (!isViewElement(node)) return node;

  if (node.tag === "input" && node.attrs.id === checkboxId) {
    const existing = node.attrs["aria-describedby"];
    const references =
      typeof existing === "string"
        ? existing.trim().split(/\s+/).filter(Boolean)
        : [];
    if (!references.includes(badgeId)) references.push(badgeId);
    return {
      ...node,
      attrs: { ...node.attrs, "aria-describedby": references.join(" ") },
    };
  }

  return {
    ...node,
    children: node.children.map((child) =>
      describeRetainedCheckbox(child, checkboxId, badgeId),
    ),
  };
}

function decorateSearchResultsList(
  node: ViewNode,
  badgesByIndex: ReadonlyMap<number, RetainedSearchBadge>,
): ViewNode {
  if (!isViewElement(node)) return node;
  if (node.tag === "ol" && node.attrs.id === "search-results") {
    return {
      ...node,
      children: node.children.map((child, index) => {
        const badge = badgesByIndex.get(index);
        if (badge === undefined || !isViewElement(child)) return child;
        return {
          ...child,
          children: [
            ...child.children.map((rowChild) =>
              describeRetainedCheckbox(
                rowChild,
                `result-item-${index}`,
                `result-retained-${index}`,
              ),
            ),
            retainedBadgeElement(index, badge.item),
          ],
        };
      }),
    };
  }
  return node;
}

/**
 * Find search result rows that match unloaded items still occupying context.
 * Matches only through explicit caller-supplied result-to-usage ids and
 * matching item kind; never infers identity from names.
 */
export function matchRetainedSearchRows(
  rows: readonly ResultRow[],
  retainedSnapshot: RetainedSearchSnapshot,
  resultToUsageIds: ResultToUsageIds,
): RetainedSearchBadge[] {
  const retainedById = indexRetainedItems(retainedSnapshot.staying);
  const matches: RetainedSearchBadge[] = [];

  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    if (row.kind === "belt") continue;

    const usageId = lookupUsageId(resultToUsageIds, row.id);
    if (usageId === undefined) continue;

    const retained = retainedById.get(usageId);
    if (retained === undefined || retained.kind !== row.kind) continue;

    matches.push({
      index,
      resultId: row.id,
      usageId,
      item: { ...retained },
    });
  }

  return matches;
}

/**
 * Mark each matching row on the current results or offline page. The section
 * and announcement list each matched usage identity once, even for aliases.
 * Pages with no matches omit the section and its new-session offer or guidance.
 * Never starts a session or hides non-matching search results.
 */
export function composeRetainedSearchView(
  options: RetainedSearchViewOptions,
): RetainedSearchViewResult {
  const baseView = searchView(options.searchState);
  const retainedById = indexRetainedItems(options.retainedSnapshot.staying);

  if (
    options.searchState.state !== "results" &&
    options.searchState.state !== "offline"
  ) {
    return {
      view: baseView,
      matched: [],
      retainedItems: [],
    };
  }

  const matched = matchRetainedSearchRows(
    options.searchState.rows,
    { staying: [...retainedById.values()] },
    options.resultToUsageIds,
  );

  if (matched.length === 0) {
    return {
      view: baseView,
      matched: [],
      retainedItems: [],
    };
  }

  const badgesByIndex = new Map<number, RetainedSearchBadge>();
  const uniqueRetained = new Map<string, RetainedItem>();
  for (const badge of matched) {
    badgesByIndex.set(badge.index, badge);
    if (!uniqueRetained.has(badge.usageId)) {
      uniqueRetained.set(badge.usageId, badge.item);
    }
  }

  const retainedItems = [...uniqueRetained.values()];
  const body = baseView.body.map((node) =>
    decorateSearchResultsList(node, badgesByIndex),
  );
  const section = retainedSection(retainedItems, options.newSession);
  if (section !== null) {
    body.push(section);
  }

  const retainedNote = retainedAnnouncement(retainedItems);
  const announcement =
    retainedNote === null
      ? baseView.announcement
      : baseView.announcement === null
        ? retainedNote
        : `${baseView.announcement} ${retainedNote}`;

  return {
    view: {
      title: baseView.title,
      body,
      announcement,
    },
    matched,
    retainedItems,
  };
}

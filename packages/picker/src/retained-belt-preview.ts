import { beltView, type BeltViewInput } from "./belt-view.ts";
import {
  retainedAnnouncement,
  retainedSection,
  type NewSessionSupport,
  type RetainedItem,
} from "./retained-items.ts";
import type { PickerView, ViewElement, ViewNode } from "./picker-view.ts";

export type BeltItemToUsageIds =
  ReadonlyMap<string, string> | Readonly<Record<string, string>>;

export type RetainedBeltSnapshot = {
  readonly staying: readonly RetainedItem[];
};

export type RetainedBeltMatch = {
  readonly beltItemId: string;
  readonly usageId: string;
  readonly item: RetainedItem;
};

export type RetainedBeltViewOptions = {
  readonly beltInput: BeltViewInput;
  readonly retainedSnapshot: RetainedBeltSnapshot;
  readonly beltItemToUsageIds: BeltItemToUsageIds;
  readonly newSession: NewSessionSupport;
};

export type RetainedBeltViewResult = {
  readonly view: PickerView;
  readonly matched: readonly RetainedBeltMatch[];
  readonly retainedItems: readonly RetainedItem[];
};

function isUsageIdMap(
  mapping: BeltItemToUsageIds,
): mapping is ReadonlyMap<string, string> {
  return mapping instanceof Map;
}

function lookupUsageId(
  mapping: BeltItemToUsageIds,
  beltItemId: string,
): string | undefined {
  const value = isUsageIdMap(mapping)
    ? mapping.get(beltItemId)
    : Object.hasOwn(mapping, beltItemId)
      ? mapping[beltItemId]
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

function matchBeltItems(
  beltInput: BeltViewInput,
  retainedById: ReadonlyMap<string, RetainedItem>,
  beltItemToUsageIds: BeltItemToUsageIds,
): RetainedBeltMatch[] {
  const matches: RetainedBeltMatch[] = [];
  for (const beltItem of beltInput.items) {
    if (beltItem.unavailable !== undefined && beltItem.unavailable !== "") {
      continue;
    }
    const usageId = lookupUsageId(beltItemToUsageIds, beltItem.id);
    if (usageId === undefined) continue;
    const retained = retainedById.get(usageId);
    if (retained === undefined || retained.kind !== beltItem.kind) continue;
    matches.push({ beltItemId: beltItem.id, usageId, item: { ...retained } });
  }
  return matches;
}

function isElement(node: ViewNode): node is ViewElement {
  return typeof node !== "string";
}

function retainedBadge(index: number, item: RetainedItem): ViewElement {
  return {
    tag: "p",
    attrs: { id: `belt-retained-${index}` },
    children: [
      { tag: "strong", attrs: {}, children: ["Unloaded, still in context"] },
      ` (about ${item.tokens} tokens estimate)`,
    ],
  };
}

function decorateBeltItems(
  node: ViewNode,
  badgeByItemId: ReadonlyMap<string, { index: number; item: RetainedItem }>,
): ViewNode {
  if (!isElement(node)) return node;
  if (node.tag === "li") {
    const checkbox = node.children.find(
      (child) =>
        isElement(child) &&
        child.tag === "label" &&
        child.children.some(
          (labelChild) =>
            isElement(labelChild) &&
            labelChild.tag === "input" &&
            labelChild.attrs.name === "item",
        ),
    );
    if (
      checkbox !== undefined &&
      isElement(checkbox) &&
      checkbox.tag === "label"
    ) {
      const input = checkbox.children.find(
        (child) =>
          isElement(child) &&
          child.tag === "input" &&
          child.attrs.name === "item",
      );
      if (
        input !== undefined &&
        isElement(input) &&
        typeof input.attrs.value === "string"
      ) {
        const badge = badgeByItemId.get(input.attrs.value);
        if (badge !== undefined) {
          return {
            ...node,
            children: [
              ...node.children,
              retainedBadge(badge.index, badge.item),
            ],
          };
        }
      }
    }
  }
  return {
    ...node,
    children: node.children.map((child) =>
      decorateBeltItems(child, badgeByItemId),
    ),
  };
}

/** Compose the belt preview with exact retained markers and the existing new-session offer. */
export function composeRetainedBeltView(
  options: RetainedBeltViewOptions,
): RetainedBeltViewResult {
  const baseView = beltView(options.beltInput);
  const retainedById = indexRetainedItems(options.retainedSnapshot.staying);
  const matched = matchBeltItems(
    options.beltInput,
    retainedById,
    options.beltItemToUsageIds,
  );
  const uniqueRetained = new Map<string, RetainedItem>();
  const badgeByItemId = new Map<
    string,
    { index: number; item: RetainedItem }
  >();
  for (const match of matched) {
    badgeByItemId.set(match.beltItemId, {
      index: badgeByItemId.size,
      item: match.item,
    });
    if (!uniqueRetained.has(match.usageId)) {
      uniqueRetained.set(match.usageId, match.item);
    }
  }

  const retainedItems = [...uniqueRetained.values()];
  const body = baseView.body.map((node) =>
    decorateBeltItems(node, badgeByItemId),
  );
  const section = retainedSection(retainedItems, options.newSession);
  if (section !== null) body.push(section);

  const retainedNote = retainedAnnouncement(retainedItems);
  const announcement =
    retainedNote === null
      ? baseView.announcement
      : baseView.announcement === null
        ? retainedNote
        : `${baseView.announcement} ${retainedNote}`;

  return {
    view: { title: baseView.title, body, announcement },
    matched,
    retainedItems,
  };
}

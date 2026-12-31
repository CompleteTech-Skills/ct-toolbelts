import { el, type ViewElement } from "./picker-view.ts";
import type { OtherItem, OtherItemsReport } from "./other-items.ts";

export type OtherInventoryChanges =
  | { comparable: false; reason: string }
  | {
      comparable: true;
      added: readonly OtherItem[];
      removed: readonly OtherItem[];
      newlyEstimated: readonly OtherItem[];
    };

const TITLE = "Changes to items not loaded by Tool Belts";

function identity(item: OtherItem): string {
  return JSON.stringify([item.kind, item.name]);
}

function compareLabel(a: OtherItem, b: OtherItem): number {
  if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  if (a.tokens === null && b.tokens !== null) return 1;
  if (a.tokens !== null && b.tokens === null) return -1;
  if (a.tokens === null || b.tokens === null) return 0;
  return a.tokens - b.tokens;
}

function grouped(items: readonly OtherItem[]): Map<string, OtherItem[]> {
  const result = new Map<string, OtherItem[]>();
  for (const item of items) {
    const key = identity(item);
    const group = result.get(key) ?? [];
    group.push(item);
    result.set(key, group);
  }
  for (const group of result.values()) group.sort(compareLabel);
  return result;
}

/** Compare two complete filtered reports by the fields the agent provides. */
export function compareOtherInventories(
  previous: OtherItemsReport | undefined,
  current: OtherItemsReport | undefined,
): OtherInventoryChanges {
  if (previous === undefined || !previous.supported) {
    return {
      comparable: false,
      reason:
        previous?.supported === false
          ? previous.reason
          : "previous report unavailable",
    };
  }
  if (current === undefined || !current.supported) {
    return {
      comparable: false,
      reason:
        current?.supported === false
          ? current.reason
          : "current report unavailable",
    };
  }

  const before = grouped(previous.items);
  const after = grouped(current.items);
  const added: OtherItem[] = [];
  const removed: OtherItem[] = [];
  const newlyEstimated: OtherItem[] = [];
  const keys = new Set([...before.keys(), ...after.keys()]);

  for (const key of keys) {
    const oldItems = [...(before.get(key) ?? [])];
    const newItems = [...(after.get(key) ?? [])];
    const matchedNew = new Set<number>();
    const oldRemaining: OtherItem[] = [];

    // Exact sizes establish the least ambiguous matches when labels repeat.
    for (const oldItem of oldItems) {
      const match = newItems.findIndex(
        (newItem, index) =>
          !matchedNew.has(index) && newItem.tokens === oldItem.tokens,
      );
      if (match < 0) oldRemaining.push(oldItem);
      else matchedNew.add(match);
    }

    const newRemaining = newItems.filter((_, index) => !matchedNew.has(index));
    const stillOld: OtherItem[] = [];
    const stillNew = [...newRemaining];

    // A null-to-number transition is a new estimate for a repeated label.
    for (const oldItem of oldRemaining) {
      const match =
        oldItem.tokens === null
          ? stillNew.findIndex((newItem) => newItem.tokens !== null)
          : -1;
      if (match < 0) stillOld.push(oldItem);
      else newlyEstimated.push(stillNew.splice(match, 1)[0]!);
    }

    // Remaining occurrences still represent the same kind/name labels; size
    // revisions do not establish inventory churn. Only surplus occurrences do.
    const pairedCount = Math.min(stillOld.length, stillNew.length);
    removed.push(...stillOld.slice(pairedCount));
    added.push(...stillNew.slice(pairedCount));
  }

  added.sort(compareLabel);
  removed.sort(compareLabel);
  newlyEstimated.sort(compareLabel);
  return { comparable: true, added, removed, newlyEstimated };
}

function itemText(item: OtherItem): string {
  const size =
    item.tokens === null
      ? "Size not known"
      : `about ${item.tokens} tokens (estimate)`;
  return `${item.kind} ${item.name}: ${size}`;
}

function listSection(title: string, items: readonly OtherItem[]): ViewElement {
  if (items.length === 0) return el("p", {}, `${title}: none`);
  let knownTokens = 0;
  let unknown = 0;
  for (const item of items) {
    if (item.tokens === null) unknown += 1;
    else knownTokens += item.tokens;
  }
  const total =
    unknown === items.length
      ? "known token subtotal: none; all sizes unknown"
      : `known token subtotal: about ${knownTokens} tokens (estimate)${unknown > 0 ? `; ${unknown} with unknown size` : ""}`;
  return el(
    "div",
    {},
    el("h3", {}, title),
    el("p", {}, total),
    el("ul", {}, ...items.map((item) => el("li", {}, itemText(item)))),
  );
}

export function otherInventoryChangesSection(
  changes: OtherInventoryChanges,
): ViewElement {
  if (!changes.comparable) {
    return el(
      "section",
      {},
      el("h2", {}, TITLE),
      el(
        "p",
        {},
        `Comparison unavailable: ${changes.reason}. No additions or removals are inferred.`,
      ),
    );
  }
  return el(
    "section",
    {},
    el("h2", {}, TITLE),
    el(
      "p",
      {},
      "Repeated kind and name labels are counted; the report does not identify individual providers.",
    ),
    listSection("Added", changes.added),
    listSection("Removed", changes.removed),
    listSection("Newly available size estimates", changes.newlyEstimated),
  );
}

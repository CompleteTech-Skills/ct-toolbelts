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
  const keys = new Set<string>(before.keys());
  for (const key of after.keys()) keys.add(key);

  for (const key of keys) {
    const oldItems = before.get(key) ?? [];
    const newItems = after.get(key) ?? [];
    const unmatchedNew = new Map<number | null, number>();
    for (const newItem of newItems) {
      unmatchedNew.set(
        newItem.tokens,
        (unmatchedNew.get(newItem.tokens) ?? 0) + 1,
      );
    }

    const oldRemaining: OtherItem[] = [];
    // Exact sizes establish the least ambiguous matches when labels repeat.
    for (const oldItem of oldItems) {
      const count = unmatchedNew.get(oldItem.tokens) ?? 0;
      if (count > 0) unmatchedNew.set(oldItem.tokens, count - 1);
      else oldRemaining.push(oldItem);
    }

    const newEstimates: OtherItem[] = [];
    const newUnknowns: OtherItem[] = [];
    for (const newItem of newItems) {
      const count = unmatchedNew.get(newItem.tokens) ?? 0;
      if (count > 0) {
        unmatchedNew.set(newItem.tokens, count - 1);
        if (newItem.tokens !== null) newEstimates.push(newItem);
        else newUnknowns.push(newItem);
      }
    }

    const stillOld: OtherItem[] = [];
    let estimateCursor = 0;
    // A null-to-number transition is a new estimate for a repeated label.
    for (const oldItem of oldRemaining) {
      if (oldItem.tokens === null && estimateCursor < newEstimates.length) {
        newlyEstimated.push(newEstimates[estimateCursor]!);
        estimateCursor += 1;
      } else {
        stillOld.push(oldItem);
      }
    }

    const stillNew: OtherItem[] = [];
    for (let i = estimateCursor; i < newEstimates.length; i += 1) {
      stillNew.push(newEstimates[i]!);
    }
    for (const item of newUnknowns) {
      stillNew.push(item);
    }

    // Remaining occurrences still represent the same kind/name labels; size
    // revisions do not establish inventory churn. Only surplus occurrences do.
    const pairedCount = Math.min(stillOld.length, stillNew.length);
    for (let i = pairedCount; i < stillOld.length; i += 1) {
      removed.push(stillOld[i]!);
    }
    for (let i = pairedCount; i < stillNew.length; i += 1) {
      added.push(stillNew[i]!);
    }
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

import {
  estimateItemSize,
  estimateItemsSize,
  type ContextItem,
} from "./item-size.ts";

/** Per-identity current snapshot accounting without retaining context text. */
export type ItemSnapshotOwnership = {
  id: string;
  /** Number of supplied snapshots recorded for this identity. */
  snapshotCount: number;
  /** Prior snapshots overwritten by a later snapshot for this same identity. */
  replacedSnapshotCount: number;
  /** Unicode code points in the current (last supplied) snapshot. */
  codePoints: number;
  /** Length remainder modulo 4 for the current snapshot. */
  remainder: number;
  /** Per-item rounded estimate (ceil(codePoints / 4)) for the current snapshot. */
  estimatedTokens: number;
  /** Synthetic group identifier when another distinct identity holds the exact same body, or null. */
  sharedGroupId: string | null;
};

/** Exact repeated body shared across two or more distinct current identities. */
export type RepeatedTextGroup = {
  /** Synthetic identifier for this repeated body; never contains context text. */
  groupId: string;
  /** Distinct participating identities holding this exact body in current state. */
  itemIds: string[];
  /** Number of distinct identities holding this exact body. */
  itemCount: number;
  /** Unicode code points in one copy of the body. */
  codePointsPerItem: number;
  /** Length remainder modulo 4 for one copy of the body. */
  remainder: number;
  /** Rounded estimate for one copy (ceil(codePointsPerItem / 4)). */
  perItemEstimatedTokens: number;
  /** Combined estimate charged by estimateItemsSize across all participating items. */
  actualCombinedTokens: number;
  /** Reference cost of one copy only; does not deduplicate charged text. */
  singleCopyEstimatedTokens: number;
  /** Reference cost if the concatenated copies were rounded once instead of per item. */
  combinedOnceRoundedTokens: number;
  /** Extra estimated tokens from delivering this body to additional distinct identities. */
  repetitionOverheadTokens: number;
  /** Extra estimated tokens from rounding each copy separately instead of once together. */
  roundingOverheadTokens: number;
};

/**
 * Pure ownership breakdown of current per-item snapshots matching estimateItemsSize.
 *
 * All token values are shared character-based estimates (Unicode code points
 * divided by 4, rounded up per item), not real tokenizer measurements.
 * Context bodies are never copied into the returned report.
 */
export type RepeatedTextOwnershipReport = {
  basis: "estimated";
  /** Total supplied snapshot entries (including replaced prior snapshots). */
  snapshotCount: number;
  /** Distinct identities present in the current snapshot state. */
  itemCount: number;
  /** Prior snapshots overwritten by a later snapshot for the same identity. */
  replacedSnapshotCount: number;
  /** Distinct identities that had at least one prior snapshot replaced. */
  replacedItemCount: number;
  /** Distinct identities that had at least one prior snapshot replaced. */
  replacedItemIds: string[];
  /** Distinct exact bodies across current snapshots. */
  uniqueBodyCount: number;
  /** Exact bodies shared across two or more distinct current identities. */
  repeatedGroupCount: number;
  /** Distinct current identities participating in any repeated body group. */
  repeatedItemCount: number;
  /** Total Unicode code points across all current snapshots. */
  totalCodePoints: number;
  /** Exact total returned by estimateItemsSize(items) without deduplication. */
  estimatedTokens: number;
  /** Reference cost if all current snapshots were concatenated and rounded once. */
  combinedOnceRoundedTokens: number;
  /** Extra estimated tokens from per-item rounding (estimatedTokens - combinedOnceRoundedTokens). */
  roundingDifferenceTokens: number;
  /** Reference sum counting each distinct exact body once; charged text is not deduplicated. */
  singleCopyEstimatedTokens: number;
  /** Extra estimated tokens attributable to repeated bodies across distinct identities. */
  repeatedDeliveryDifferenceTokens: number;
  /** Per-identity current snapshot summaries (no bodies). */
  items: ItemSnapshotOwnership[];
  /** Exact repeated body groups across distinct identities (no bodies). */
  repeatedGroups: RepeatedTextGroup[];
};

function countCodePoints(text: string): number {
  let count = 0;
  for (const _ of text) {
    count += 1;
  }
  return count;
}

/**
 * Explain why identical text can contribute different estimated token amounts
 * across distinct identities without changing estimateItemsSize or deduplicating
 * charged text.
 *
 * Repeated entries for the same identity are treated as snapshot replacements
 * (matching estimateItemsSize's last-write-wins state) and kept distinct from
 * identical bodies delivered to different identities.
 */
export function estimateRepeatedTextOwnership(
  items: readonly ContextItem[],
): RepeatedTextOwnershipReport {
  if (!Array.isArray(items)) {
    throw new TypeError("Items must be an array");
  }

  const currentContextById = new Map<string, string>();
  const snapshotCountById = new Map<string, number>();

  for (const item of items) {
    if (typeof item !== "object" || item === null) {
      throw new TypeError("Each item must be an object");
    }
    if (typeof item.id !== "string" || item.id.trim().length === 0) {
      throw new TypeError("Item id must be a non-empty string");
    }
    if (typeof item.context !== "string") {
      throw new TypeError("Item context must be a string");
    }

    currentContextById.set(item.id, item.context);
    snapshotCountById.set(item.id, (snapshotCountById.get(item.id) ?? 0) + 1);
  }

  // Group distinct identities by exact body string equality.
  const idsByExactBody = new Map<string, string[]>();
  for (const [id, context] of currentContextById) {
    const existing = idsByExactBody.get(context);
    if (existing === undefined) {
      idsByExactBody.set(context, [id]);
    } else {
      existing.push(id);
    }
  }

  const sharedGroupIdByItemId = new Map<string, string>();
  const repeatedGroups: RepeatedTextGroup[] = [];
  let singleCopyEstimatedTokens = 0;
  let repeatedItemCount = 0;
  let repeatedDeliveryDifferenceTokens = 0;

  for (const [body, itemIds] of idsByExactBody) {
    const codePointsPerItem = countCodePoints(body);
    const perItemEstimatedTokens = estimateItemSize(body);
    singleCopyEstimatedTokens += perItemEstimatedTokens;

    if (itemIds.length < 2) {
      continue;
    }

    const groupId = `repeated-${repeatedGroups.length + 1}`;
    for (const id of itemIds) {
      sharedGroupIdByItemId.set(id, groupId);
    }

    const itemCount = itemIds.length;
    const actualCombinedTokens = itemCount * perItemEstimatedTokens;
    const combinedOnceRoundedTokens = Math.ceil(
      (itemCount * codePointsPerItem) / 4,
    );
    const repetitionOverheadTokens =
      actualCombinedTokens - perItemEstimatedTokens;
    const roundingOverheadTokens =
      actualCombinedTokens - combinedOnceRoundedTokens;

    repeatedItemCount += itemCount;
    repeatedDeliveryDifferenceTokens += repetitionOverheadTokens;

    repeatedGroups.push({
      groupId,
      itemIds: [...itemIds],
      itemCount,
      codePointsPerItem,
      remainder: codePointsPerItem % 4,
      perItemEstimatedTokens,
      actualCombinedTokens,
      singleCopyEstimatedTokens: perItemEstimatedTokens,
      combinedOnceRoundedTokens,
      repetitionOverheadTokens,
      roundingOverheadTokens,
    });
  }

  const itemReports: ItemSnapshotOwnership[] = [];
  const replacedItemIds: string[] = [];
  let replacedSnapshotCount = 0;
  let totalCodePoints = 0;

  for (const [id, context] of currentContextById) {
    const count = snapshotCountById.get(id) ?? 1;
    const replaced = count - 1;
    if (replaced > 0) {
      replacedSnapshotCount += replaced;
      replacedItemIds.push(id);
    }

    const codePoints = countCodePoints(context);
    totalCodePoints += codePoints;

    itemReports.push({
      id,
      snapshotCount: count,
      replacedSnapshotCount: replaced,
      codePoints,
      remainder: codePoints % 4,
      estimatedTokens: estimateItemSize(context),
      sharedGroupId: sharedGroupIdByItemId.get(id) ?? null,
    });
  }

  const estimatedTokens = estimateItemsSize(items);
  const combinedOnceRoundedTokens = Math.ceil(totalCodePoints / 4);

  return {
    basis: "estimated",
    snapshotCount: items.length,
    itemCount: currentContextById.size,
    replacedSnapshotCount,
    replacedItemCount: replacedItemIds.length,
    replacedItemIds,
    uniqueBodyCount: idsByExactBody.size,
    repeatedGroupCount: repeatedGroups.length,
    repeatedItemCount,
    totalCodePoints,
    estimatedTokens,
    combinedOnceRoundedTokens,
    roundingDifferenceTokens: estimatedTokens - combinedOnceRoundedTokens,
    singleCopyEstimatedTokens,
    repeatedDeliveryDifferenceTokens,
    items: itemReports,
    repeatedGroups,
  };
}

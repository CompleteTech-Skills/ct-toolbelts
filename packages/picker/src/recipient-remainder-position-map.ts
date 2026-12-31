/** Read-only links from remainder entries back to their import preview rows. */

import type { ImportRow } from "../../core/src/import-preview.ts";
import type { BeltItem } from "../../core/src/belt-reader.ts";
import type {
  ExcludedItemRecord,
  RemainingItemProvenance,
  RecipientRemainderProvenanceReview,
} from "../../core/src/recipient-remainder-provenance.ts";
import type {
  LoadableItem,
  UnavailableReason,
} from "../../core/src/unavailable-items.ts";

type RowIdentity =
  | {
      readonly kind: "skill";
      readonly name: string;
      readonly repo: string;
      readonly path: string;
      readonly commit: string;
    }
  | {
      readonly kind: "tool";
      readonly server: string;
      readonly address: string | null;
      readonly tool: string;
      readonly fingerprint: string;
    };

export type RecipientRemainderPosition = RowIdentity & {
  /** One-based position in the original import preview. */
  readonly originalPosition: number;
  /** One-based position in the proposed remainder preview, or null if omitted. */
  readonly remainingPosition: number | null;
  /** The original belt item containing this row. */
  readonly itemPosition: number;
  readonly omissionReason: UnavailableReason | null;
  readonly omissionMessage: string | null;
};

export type RecipientRemainderPositionMap = {
  readonly rows: readonly RecipientRemainderPosition[];
  readonly canLoad: boolean;
};

function rowsForItem(item: LoadableItem): RowIdentity[] {
  if (item.kind === "skill") {
    return [
      {
        kind: "skill",
        name: item.name,
        repo: item.repo,
        path: item.path,
        commit: item.commit,
      },
    ];
  }
  return item.tools.map((tool) => ({
    kind: "tool",
    server: item.server,
    address: item.package ?? item.url ?? null,
    tool: tool.name,
    fingerprint: tool.fingerprint,
  }));
}

function sameRow(left: RowIdentity, right: RowIdentity): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === "skill" && right.kind === "skill") {
    return (
      left.name === right.name &&
      left.repo === right.repo &&
      left.path === right.path &&
      left.commit === right.commit
    );
  }
  return (
    left.kind === "tool" &&
    right.kind === "tool" &&
    left.server === right.server &&
    left.address === right.address &&
    left.tool === right.tool &&
    left.fingerprint === right.fingerprint
  );
}

// Filtering and reordering belong to the proposal. The review itself describes
// entire original items, including every tool in preview order.
function matchesItem(
  original: BeltItem | undefined,
  entry: ExcludedItemRecord | RemainingItemProvenance,
): boolean {
  if (entry.kind === "skill") {
    return (
      original?.kind === "skill" &&
      original.name === ("label" in entry ? entry.label : entry.name) &&
      original.repo === entry.repo &&
      original.path === entry.path &&
      original.commit === entry.commit
    );
  }

  if (original?.kind !== "tool" || original.server !== entry.server)
    return false;
  // Only addressless servers can be excluded by checkAvailability.
  const address = "label" in entry ? undefined : entry;
  return (
    original.package === address?.package &&
    original.url === address?.url &&
    original.tools.length === entry.tools.length &&
    entry.tools.every(
      (tool, index) =>
        original.tools[index].name === tool.name &&
        original.tools[index].fingerprint === tool.fingerprint,
    )
  );
}

/**
 * Map import preview rows to their exact positions in a recipient remainder.
 * The review is data only: this function does not recheck availability, load,
 * set up, or change any decision.
 */
export function recipientRemainderPositionMap(
  originalRows: readonly ImportRow[],
  originalItems: readonly BeltItem[],
  review: RecipientRemainderProvenanceReview,
  remainderItems: readonly BeltItem[] = review.proposedItems,
): RecipientRemainderPositionMap {
  const omittedByItem = new Map<number, ExcludedItemRecord>();
  for (const entry of review.excluded) {
    const index = entry.itemIndex;
    if (omittedByItem.has(index) || !matchesItem(originalItems[index], entry)) {
      throw new Error("Exclusion does not match the original item");
    }
    omittedByItem.set(index, entry);
  }
  const remainingIndexes = new Set<number>();
  for (const entry of review.remaining) {
    const index = entry.itemIndex;
    if (
      omittedByItem.has(index) ||
      remainingIndexes.has(index) ||
      !matchesItem(originalItems[index], entry)
    ) {
      throw new Error("Remainder row does not match the original item");
    }
    remainingIndexes.add(index);
  }
  if (
    review.status === "proposed" &&
    remainingIndexes.size + omittedByItem.size !== originalItems.length
  ) {
    throw new Error("Remainder rows do not cover the original items");
  }
  const rows: RecipientRemainderPosition[] = [];
  const eligibleIndexes: number[] = [];
  for (const [itemIndex, item] of originalItems.entries()) {
    const omitted = omittedByItem.get(itemIndex);
    for (const identity of rowsForItem(item)) {
      const index = rows.length;
      const row = originalRows[index];
      if (row === undefined || !sameRow(identity, row)) {
        throw new Error("Import preview rows do not match the original items");
      }
      if (remainingIndexes.has(itemIndex)) eligibleIndexes.push(index);
      rows.push({
        ...identity,
        originalPosition: index + 1,
        remainingPosition: null,
        itemPosition: itemIndex + 1,
        omissionReason: omitted?.reason ?? null,
        omissionMessage: omitted?.message ?? null,
      });
    }
  }
  if (rows.length !== originalRows.length) {
    throw new Error("Import preview contains rows outside the original items");
  }

  // A proposal can filter or reorder tools, but each reviewed row may occur only once.
  let matched = 0;
  if (review.status === "proposed") {
    for (const item of remainderItems) {
      for (const row of rowsForItem(item)) {
        const index = eligibleIndexes.find(
          (i) => rows[i].remainingPosition === null && sameRow(row, rows[i]),
        );
        if (index === undefined) {
          throw new Error("Remainder row does not match the current review");
        }
        rows[index] = { ...rows[index], remainingPosition: ++matched };
      }
    }
  }
  return { rows, canLoad: matched > 0 };
}

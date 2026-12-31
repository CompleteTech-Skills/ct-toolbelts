/** Read-only links from remainder entries back to their import preview rows. */

import type { ImportRow } from "../../core/src/import-preview.ts";
import type { BeltItem } from "../../core/src/belt-reader.ts";
import type { RecipientRemainderProvenanceReview } from "../../core/src/recipient-remainder-provenance.ts";
import type { UnavailableReason } from "../../core/src/unavailable-items.ts";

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

function rowsForItem(item: BeltItem): RowIdentity[] {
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
    left.tool === right.tool &&
    left.fingerprint === right.fingerprint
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
  const originalByItem = new Map<number, number[]>();
  let rowPosition = 0;
  for (
    let itemPosition = 0;
    itemPosition < originalItems.length;
    itemPosition++
  ) {
    const itemRows = rowsForItem(originalItems[itemPosition]!);
    const positions: number[] = [];
    for (const expected of itemRows) {
      const row = originalRows[rowPosition];
      if (row === undefined || !sameRow(expected, row)) {
        throw new Error("Import preview rows do not match the original items");
      }
      positions.push(rowPosition + 1);
      rowPosition++;
    }
    originalByItem.set(itemPosition, positions);
  }
  if (rowPosition !== originalRows.length) {
    throw new Error("Import preview contains rows outside the original items");
  }

  const remainingByItem = new Map<number, (number | null)[]>();
  if (review.status === "proposed") {
    let remainingPosition = 0;
    const usedRowsByItem = new Map<number, Set<number>>();
    for (const item of remainderItems) {
      for (const row of rowsForItem(item)) {
        let match: number | undefined;
        let matchRow: number | undefined;
        for (let index = 0; index < originalItems.length; index++) {
          const candidates = rowsForItem(originalItems[index]!);
          const used = usedRowsByItem.get(index) ?? new Set<number>();
          for (let candidate = 0; candidate < candidates.length; candidate++) {
            if (!used.has(candidate) && sameRow(row, candidates[candidate]!)) {
              match = index;
              matchRow = candidate;
              break;
            }
          }
          if (match !== undefined) break;
        }
        if (match === undefined || matchRow === undefined) {
          throw new Error("Remainder row does not match the original items");
        }
        const used = usedRowsByItem.get(match) ?? new Set<number>();
        used.add(matchRow);
        usedRowsByItem.set(match, used);
        const positions =
          remainingByItem.get(match) ??
          Array.from(
            { length: rowsForItem(originalItems[match]!).length },
            () => null,
          );
        positions[matchRow] = ++remainingPosition;
        remainingByItem.set(match, positions);
      }
    }
  }

  const omittedByItem = new Map(
    review.excluded.map((entry) => [entry.itemIndex, entry]),
  );
  const rows: RecipientRemainderPosition[] = [];
  for (
    let itemPosition = 0;
    itemPosition < originalItems.length;
    itemPosition++
  ) {
    const item = originalItems[itemPosition]!;
    const identities = rowsForItem(item);
    const originalPositions = originalByItem.get(itemPosition)!;
    const remainingPositions = remainingByItem.get(itemPosition);
    const omitted = omittedByItem.get(itemPosition);
    identities.forEach((identity, index) => {
      rows.push({
        ...identity,
        originalPosition: originalPositions[index]!,
        remainingPosition: remainingPositions?.[index] ?? null,
        itemPosition: itemPosition + 1,
        omissionReason: omitted?.reason ?? null,
        omissionMessage: omitted?.message ?? null,
      });
    });
  }

  const canLoad = review.status === "proposed" && remainderItems.length > 0;
  return { rows, canLoad };
}

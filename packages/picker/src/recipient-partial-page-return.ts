/** Read-only navigation between full and available-only recipient previews. */

import type { BeltItem } from "../../core/src/belt-reader.ts";
import type { Availability } from "../../core/src/unavailable-items.ts";
import type { ImportReviewChapterIndex } from "./import-review-chapter-index.ts";

export type RecipientPartialPageReturn = {
  /** The stable one-based row anchor in the complete original file. */
  readonly originalAnchorPosition: number;
  /** The selected one-based original row, or null when no row survives. */
  readonly selectedOriginalPosition: number | null;
  /** Page in the requested projection, or null when no row survives. */
  readonly pageNumber: number | null;
  readonly pageSize: number;
  readonly nearestDirection: "at-anchor" | "before" | "after" | null;
  /** Exact original row identity selected for reading. */
  readonly row: RecipientPartialPageRow | null;
  /** Reason and source message when the anchor row is unavailable. */
  readonly omissionReason: string | null;
  readonly omissionMessage: string | null;
};

export type RecipientPartialPageRow =
  | {
      readonly kind: "skill";
      readonly name: string;
      readonly repo: string;
      readonly path: string;
      readonly commit: string;
      readonly itemPosition: number;
      readonly toolOccurrence: null;
    }
  | {
      readonly kind: "tool";
      readonly server: string;
      readonly name: string;
      readonly fingerprint: string;
      readonly itemPosition: number;
      /** One-based occurrence within the server's original tool list. */
      readonly toolOccurrence: number;
    };

function itemKey(item: BeltItem): string {
  return item.kind === "skill"
    ? JSON.stringify(["skill", item.name, item.repo, item.path, item.commit])
    : JSON.stringify([
        "tool",
        item.server,
        item.package ?? null,
        item.url ?? null,
        item.tools.map(({ name, fingerprint }) => [name, fingerprint]),
      ]);
}

function rowForItem(
  item: BeltItem,
  itemPosition: number,
): RecipientPartialPageRow[] {
  if (item.kind === "skill") {
    return [
      {
        kind: "skill",
        name: item.name,
        repo: item.repo,
        path: item.path,
        commit: item.commit,
        itemPosition,
        toolOccurrence: null,
      },
    ];
  }
  return item.tools.map((tool, index) => ({
    kind: "tool" as const,
    server: item.server,
    name: tool.name,
    fingerprint: tool.fingerprint,
    itemPosition,
    toolOccurrence: index + 1,
  }));
}

/**
 * Resolve a reader's original row anchor in the current availability view.
 * The original row coordinate remains the return anchor across page-size and
 * availability changes. This function only projects existing data; it never
 * submits a choice or changes recipient state.
 */
export function resolveRecipientPartialPageReturn(
  index: ImportReviewChapterIndex,
  availability: Availability<BeltItem>,
  originalAnchorPosition: number,
  pageSize: number,
): RecipientPartialPageReturn {
  if (
    !Number.isSafeInteger(originalAnchorPosition) ||
    originalAnchorPosition < 1 ||
    originalAnchorPosition > index.totalRows
  ) {
    throw new RangeError(
      "originalAnchorPosition must identify an original row",
    );
  }
  if (!Number.isSafeInteger(pageSize) || pageSize < 1) {
    throw new RangeError("pageSize must be a positive safe integer");
  }

  const states = new Map<
    string,
    {
      available: boolean;
      unavailable: Availability<BeltItem>["unavailable"][number] | null;
    }[]
  >();
  for (const item of availability.available) {
    const key = itemKey(item);
    const matching = states.get(key) ?? [];
    matching.push({ available: true, unavailable: null });
    states.set(key, matching);
  }
  for (const entry of availability.unavailable) {
    const key = itemKey(entry.item);
    const matching = states.get(key) ?? [];
    matching.push({ available: false, unavailable: entry });
    states.set(key, matching);
  }

  const candidates: { position: number; row: RecipientPartialPageRow }[] = [];
  let originalPosition = 0;
  let anchorUnavailable:
    Availability<BeltItem>["unavailable"][number] | undefined;
  for (const chapter of index.chapters) {
    const key = itemKey(chapter.item as BeltItem);
    const state = states.get(key)?.shift();
    if (state === undefined) {
      throw new RangeError("availability does not cover the original items");
    }
    const rows = rowForItem(chapter.item as BeltItem, chapter.entryPosition);
    for (const row of rows) {
      originalPosition += 1;
      if (originalPosition === originalAnchorPosition && !state.available) {
        anchorUnavailable = state.unavailable ?? undefined;
      }
      if (state.available) candidates.push({ position: originalPosition, row });
    }
  }
  if ([...states.values()].some((matching) => matching.length > 0)) {
    throw new RangeError(
      "availability contains items outside the original file",
    );
  }

  const anchorCandidate = candidates.find(
    ({ position }) => position === originalAnchorPosition,
  );
  const selected =
    anchorCandidate ??
    candidates.reduce<
      { position: number; row: RecipientPartialPageRow } | undefined
    >((nearest, candidate) => {
      if (nearest === undefined) return candidate;
      const distance = Math.abs(candidate.position - originalAnchorPosition);
      const nearestDistance = Math.abs(
        nearest.position - originalAnchorPosition,
      );
      return distance < nearestDistance ||
        (distance === nearestDistance && candidate.position < nearest.position)
        ? candidate
        : nearest;
    }, undefined);

  return Object.freeze({
    originalAnchorPosition,
    selectedOriginalPosition: selected?.position ?? null,
    pageNumber: selected
      ? Math.floor((selected.position - 1) / pageSize) + 1
      : null,
    pageSize,
    nearestDirection: selected
      ? selected.position === originalAnchorPosition
        ? "at-anchor"
        : selected.position < originalAnchorPosition
          ? "before"
          : "after"
      : null,
    row: selected?.row ?? null,
    omissionReason: anchorUnavailable?.reason ?? null,
    omissionMessage: anchorUnavailable?.message ?? null,
  });
}

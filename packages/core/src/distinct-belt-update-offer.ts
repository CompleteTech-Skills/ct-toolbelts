import type { Belt, BeltItem } from "./belt-reader.ts";
import type { LibraryEntry } from "./belt-library.ts";
import { offerBeltUpdate } from "./belt-update-offer.ts";
import { summarizeDistinctBeltItemChanges } from "./distinct-belt-item-summary.ts";

/** Offer an update with identity-aware labels for gained and conflicting items. */
export function offerDistinctBeltUpdate(
  entry: LibraryEntry,
  belt: Belt,
  added: readonly BeltItem[],
) {
  const offer = offerBeltUpdate(entry, belt, added);
  if (offer === null) return null;
  const summary = summarizeDistinctBeltItemChanges(
    belt.items,
    added,
    offer.items,
  );
  return { ...offer, gained: summary.gained, conflicts: summary.conflicts };
}

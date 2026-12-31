import type { MergeableListing, MergedListing } from "./merge-listings.ts";

export type EvidenceLossListing = MergeableListing & {
  fixturePosition: number;
};

export type EvidenceLossStage = {
  label: string;
  changedPosition: number | null;
  listings: EvidenceLossListing[];
};

/** Build a small, stable fixture for replaying repository evidence changes. */
export function makeEvidenceLossStages(
  orderedListings: readonly EvidenceLossListing[],
  changedPosition: number,
): EvidenceLossStage[] {
  const original = [...orderedListings];
  const changed = original.find(
    (item) => item.fixturePosition === changedPosition,
  );
  if (changed === undefined) throw new Error("Unknown fixture position");

  const withoutPath = original.map((item) =>
    item.fixturePosition === changedPosition
      ? omitFields(item, ["path"])
      : item,
  );
  const withoutRepository = withoutPath.map((item) =>
    item.fixturePosition === changedPosition
      ? omitFields(item, ["repo"])
      : item,
  );

  return [
    { label: "original", changedPosition: null, listings: original },
    { label: "path lost", changedPosition, listings: withoutPath },
    {
      label: "repository lost",
      changedPosition,
      listings: withoutRepository,
    },
    { label: "restored", changedPosition: null, listings: original },
  ];
}

function omitFields(
  listing: EvidenceLossListing,
  fields: readonly (keyof EvidenceLossListing)[],
): EvidenceLossListing {
  const copy = { ...listing };
  for (const field of fields) delete copy[field];
  return copy;
}

/** Canonicalize groups by original fixture positions for stage comparisons. */
export function membershipByFixturePosition(
  groups: readonly MergedListing<EvidenceLossListing>[],
): number[][] {
  return groups
    .map((group) =>
      group.listings
        .map((listing) => listing.fixturePosition)
        .sort((left, right) => left - right),
    )
    .sort((left, right) => {
      const length = Math.min(left.length, right.length);
      for (let index = 0; index < length; index += 1) {
        if (left[index] !== right[index]) return left[index]! - right[index]!;
      }
      return left.length - right.length;
    });
}

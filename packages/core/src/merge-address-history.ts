import { mergeListings, type MergeableListing } from "./merge-listings.ts";
import {
  reusedListingAddressKey,
  type ReusedListingFolder,
} from "./merge-reused-listing-address.ts";
import {
  resolveMergedSkillOrigin,
  type MergedSkillOrigin,
} from "./merged-skill-origin.ts";

export { reusedListingAddressKey };

export type AddressHistoryFolder = ReusedListingFolder;

export type AddressHistoryCandidate = {
  id: string;
  names: string[];
  folders: AddressHistoryFolder[];
  origin: MergedSkillOrigin;
};

export type AddressHistorySnapshotState =
  "resolved" | "unresolved" | "multiple-folders";

export type AddressHistorySnapshot = {
  state: AddressHistorySnapshotState;
  names: string[];
  folders: AddressHistoryFolder[];
  candidates: AddressHistoryCandidate[];
};

export type AddressHistoryStatus =
  | "folder-switch"
  | "alias-change"
  | "clarified"
  | "unresolved"
  | "multiple-folders";

export type AddressHistoryChange = {
  source: string;
  listingUrl: string;
  status: AddressHistoryStatus;
  previousFolder: AddressHistoryFolder | null;
  currentFolder: AddressHistoryFolder | null;
  previous: AddressHistorySnapshot;
  current: AddressHistorySnapshot;
};

const compare = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function folderKey(folder: AddressHistoryFolder): string {
  return JSON.stringify([folder.repo, folder.path]);
}

function sameFolder(
  left: AddressHistoryFolder,
  right: AddressHistoryFolder,
): boolean {
  return left.repo === right.repo && left.path === right.path;
}

function sameStrings(
  left: readonly string[],
  right: readonly string[],
): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function sortFolders(
  folders: Iterable<AddressHistoryFolder>,
): AddressHistoryFolder[] {
  return [...folders].sort(
    (left, right) =>
      compare(left.repo, right.repo) || compare(left.path, right.path),
  );
}

function indexSnapshot<L extends MergeableListing>(
  listings: readonly L[],
): Map<string, AddressHistorySnapshot> {
  const merged = mergeListings(listings);
  const byAddress = new Map<
    string,
    Map<
      string,
      {
        merged: (typeof merged)[number];
        names: Set<string>;
        folders: Map<string, AddressHistoryFolder>;
      }
    >
  >();

  for (const result of merged) {
    for (const listing of result.listings) {
      const key = reusedListingAddressKey(listing.source, listing.listingUrl);
      let candidates = byAddress.get(key);
      if (candidates === undefined) {
        candidates = new Map();
        byAddress.set(key, candidates);
      }
      let candidate = candidates.get(result.id);
      if (candidate === undefined) {
        candidate = { merged: result, names: new Set(), folders: new Map() };
        candidates.set(result.id, candidate);
      }
      candidate.names.add(listing.name);
      if (listing.repo !== undefined && listing.path !== undefined) {
        const folder = { repo: listing.repo.toLowerCase(), path: listing.path };
        candidate.folders.set(folderKey(folder), folder);
      }
    }
  }

  const snapshots = new Map<string, AddressHistorySnapshot>();
  for (const [key, candidateMap] of byAddress) {
    const allNames = new Set<string>();
    const allFolders = new Map<string, AddressHistoryFolder>();
    const candidates: AddressHistoryCandidate[] = [...candidateMap.values()]
      .sort((left, right) => compare(left.merged.id, right.merged.id))
      .map((entry) => {
        const origin = resolveMergedSkillOrigin(entry.merged);
        const folders = new Map(entry.folders);
        if (origin.status === "resolved") {
          const folder = { repo: origin.repo, path: origin.path };
          folders.set(folderKey(folder), folder);
        }
        for (const name of entry.names) allNames.add(name);
        for (const [fKey, folder] of folders) allFolders.set(fKey, folder);
        return {
          id: entry.merged.id,
          names: [...entry.names].sort(compare),
          folders: sortFolders(folders.values()),
          origin: {
            ...origin,
            foundOn: [...origin.foundOn],
          },
        };
      });

    const hasMultipleFolders =
      allFolders.size > 1 ||
      candidates.some(
        (candidate) =>
          candidate.origin.status === "unresolved" &&
          (candidate.origin.reason === "multiple-folders" ||
            candidate.origin.reason === "multiple-repositories"),
      );

    const state: AddressHistorySnapshotState = hasMultipleFolders
      ? "multiple-folders"
      : candidates.length === 1 &&
          candidates[0]!.origin.status === "resolved" &&
          candidates[0]!.folders.length === 1
        ? "resolved"
        : "unresolved";

    snapshots.set(key, {
      state,
      names: [...allNames].sort(compare),
      folders: sortFolders(allFolders.values()),
      candidates,
    });
  }

  return snapshots;
}

/**
 * Compare exact (source, listingUrl) pairs across two search snapshots using
 * mergeListings and resolveMergedSkillOrigin. Detects folder switches, alias
 * changes, ambiguity becoming clear, unresolved evidence, and multiple possible
 * folders without picking an installation target.
 */
export function compareListingAddressHistory<L extends MergeableListing>(
  previousListings: readonly L[],
  currentListings: readonly L[],
): Map<string, AddressHistoryChange> {
  const previousMap = indexSnapshot(previousListings);
  const currentMap = indexSnapshot(currentListings);
  const output = new Map<string, AddressHistoryChange>();

  const sharedKeys = [...previousMap.keys()]
    .filter((key) => currentMap.has(key))
    .sort(compare);

  for (const key of sharedKeys) {
    const previous = previousMap.get(key)!;
    const current = currentMap.get(key)!;

    const previousFolder =
      previous.state === "resolved" ? previous.folders[0]! : null;
    const currentFolder =
      current.state === "resolved" ? current.folders[0]! : null;

    let status: AddressHistoryStatus | null = null;
    if (previous.state === "resolved" && current.state === "resolved") {
      if (!sameFolder(previousFolder!, currentFolder!)) {
        status = "folder-switch";
      } else if (!sameStrings(previous.names, current.names)) {
        status = "alias-change";
      }
    } else if (current.state === "resolved") {
      status = "clarified";
    } else if (
      previous.state === "multiple-folders" ||
      current.state === "multiple-folders"
    ) {
      status = "multiple-folders";
    } else {
      status = "unresolved";
    }

    if (status === null) continue;

    const [source, listingUrl] = JSON.parse(key) as [string, string];
    output.set(key, {
      source,
      listingUrl,
      status,
      previousFolder,
      currentFolder,
      previous,
      current,
    });
  }

  return output;
}

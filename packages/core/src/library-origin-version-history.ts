import type { BeltOrigin, LibraryEntry } from "./belt-library.ts";

export type LibraryOriginVersionMetadata = Pick<
  LibraryEntry,
  "id" | "origin" | "name" | "version"
>;

export type LibraryOriginVersionHistoryChange = {
  additions: LibraryOriginVersionMetadata[];
  removals: LibraryOriginVersionMetadata[];
  versionChanges: Array<{
    id: string;
    origin: BeltOrigin;
    name: string;
    fromVersion: string;
    toVersion: string;
  }>;
  textEdits: LibraryOriginVersionMetadata[];
  unresolved: string[];
};

type LibraryListing = {
  entries: readonly LibraryEntry[];
  unreadable: readonly string[];
};

type LibraryEntrySnapshot = Pick<
  LibraryEntry,
  "id" | "origin" | "name" | "version" | "text"
>;

const entryIdPattern = /^[a-f0-9]{64}$/;

function metadata(
  entry: LibraryOriginVersionMetadata,
): LibraryOriginVersionMetadata {
  return {
    id: entry.id,
    origin: entry.origin,
    name: entry.name,
    version: entry.version,
  };
}

function unreadableEntryIds(names: readonly string[]): Set<string> {
  const ids = new Set<string>();
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const id = name.slice(0, -5);
    if (entryIdPattern.test(id)) ids.add(id);
  }
  return ids;
}

/** Compare successful library reads while preserving the last readable view of failures. */
export function createLibraryOriginVersionHistory() {
  let known = new Map<string, LibraryEntrySnapshot>();
  let initialized = false;

  function observe(listing: LibraryListing): LibraryOriginVersionHistoryChange {
    const unresolvedIds = unreadableEntryIds(listing.unreadable);
    const nextEntries = new Map(
      listing.entries.map((entry) => [entry.id, entry]),
    );
    const additions: LibraryOriginVersionMetadata[] = [];
    const removals: LibraryOriginVersionMetadata[] = [];
    const versionChanges: LibraryOriginVersionHistoryChange["versionChanges"] =
      [];
    const textEdits: LibraryOriginVersionMetadata[] = [];

    for (const [id, entry] of nextEntries) {
      const previous = known.get(id);
      if (!initialized) continue;
      if (!previous) {
        additions.push(metadata(entry));
        continue;
      }
      if (previous.version !== entry.version) {
        versionChanges.push({
          id,
          origin: entry.origin,
          name: entry.name,
          fromVersion: previous.version,
          toVersion: entry.version,
        });
      } else if (previous.text !== entry.text) {
        textEdits.push(metadata(entry));
      }
    }

    const nextKnown = new Map(
      [...nextEntries].map(([id, entry]) => [id, snapshot(entry)]),
    );
    for (const [id, previous] of known) {
      if (!initialized || nextEntries.has(id)) continue;
      if (unresolvedIds.has(id)) nextKnown.set(id, previous);
      else removals.push(metadata(previous));
    }

    additions.sort((a, b) => a.id.localeCompare(b.id));
    removals.sort((a, b) => a.id.localeCompare(b.id));
    versionChanges.sort((a, b) => a.id.localeCompare(b.id));
    textEdits.sort((a, b) => a.id.localeCompare(b.id));
    known = nextKnown;
    initialized = true;

    return {
      additions,
      removals,
      versionChanges,
      textEdits,
      unresolved: [...unresolvedIds].sort((a, b) => a.localeCompare(b)),
    };
  }

  return { observe };
}

function snapshot(entry: LibraryEntry): LibraryEntrySnapshot {
  return {
    id: entry.id,
    origin: entry.origin,
    name: entry.name,
    version: entry.version,
    text: entry.text,
  };
}

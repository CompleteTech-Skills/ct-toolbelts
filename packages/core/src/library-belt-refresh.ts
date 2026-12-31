import type { BeltOrigin } from "./belt-library.ts";
import type { BeltCandidate } from "./belt-search.ts";
import { checkIndexEntry, type IndexEntry } from "./index-entry.ts";
import {
  readLibrarySearchSnapshot,
  type BeltLibraryReader,
  type UnreadableLibraryBelt,
} from "./library-search-snapshot.ts";
import type { LocalIndex } from "./local-index.ts";

/** Local-index scope for belts saved locally by the user. */
export const SAVED_BELTS_SCOPE = "personal-belts:saved";

/** Local-index scope for belts imported from a portable file. */
export const IMPORTED_BELTS_SCOPE = "personal-belts:imported";

export type RefreshLibraryBeltIndexOptions = {
  library: BeltLibraryReader;
  index: LocalIndex;
};

export type RefreshLibraryBeltIndexResult =
  | {
      status: "refreshed";
      scopes: { saved: string; imported: string };
      candidates: BeltCandidate[];
      unreadable: [];
    }
  | {
      status: "preserved";
      scopes: { saved: string; imported: string };
      candidates: BeltCandidate[];
      unreadable: UnreadableLibraryBelt[];
    };

function requirePlainObject(
  value: unknown,
  field: string,
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${field} must be an object`);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(`${field} must be a plain object`);
  }
  return value as Record<string, unknown>;
}

/** Stable local-index scope key for one personal library belt origin. */
export function libraryBeltScope(origin: BeltOrigin): string {
  if (origin === "saved") return SAVED_BELTS_SCOPE;
  if (origin === "imported") return IMPORTED_BELTS_SCOPE;
  throw new TypeError('origin must be "saved" or "imported"');
}

function personalBeltEntry(candidate: BeltCandidate): {
  origin: BeltOrigin;
  entry: IndexEntry;
} {
  if (candidate.source !== "saved" && candidate.source !== "imported") {
    throw new TypeError(
      `personal belt candidate source must be "saved" or "imported"`,
    );
  }
  const checked = checkIndexEntry(candidate.entry);
  if (checked.kind.value !== "belt") {
    throw new TypeError("personal belt candidate must have kind 'belt'");
  }
  if (!checked.private || checked.mayBeSaved) {
    throw new TypeError(
      "personal belt candidate must be private and memory-only",
    );
  }
  return {
    origin: candidate.source,
    entry: {
      ...checked,
      sources: {
        value: [candidate.source],
        origin: checked.sources.origin,
      },
      private: true,
      mayBeSaved: false,
    },
  };
}

/**
 * Rebuild the local index's memory-only personal belt scopes from the library.
 *
 * Replaces old versions and removes disappeared entries only when the library
 * read is complete (no unreadable files or records). When any file or record
 * cannot be read, returns status "preserved" with its diagnostics and leaves
 * existing index entries untouched.
 */
export async function refreshLibraryBeltIndex(
  options: RefreshLibraryBeltIndexOptions,
): Promise<RefreshLibraryBeltIndexResult> {
  const input = requirePlainObject(options, "options");
  if (
    input.library === null ||
    typeof input.library !== "object" ||
    typeof (input.library as { list?: unknown }).list !== "function"
  ) {
    throw new TypeError("library must provide a list method");
  }
  if (
    input.index === null ||
    typeof input.index !== "object" ||
    typeof (input.index as { replaceScopes?: unknown }).replaceScopes !==
      "function"
  ) {
    throw new TypeError("index must provide a replaceScopes method");
  }

  const library = input.library as BeltLibraryReader;
  const index = input.index as LocalIndex;
  const scopes = {
    saved: SAVED_BELTS_SCOPE,
    imported: IMPORTED_BELTS_SCOPE,
  };

  const snapshot = await readLibrarySearchSnapshot(library);
  if (snapshot.unreadable.length > 0) {
    return {
      status: "preserved",
      scopes,
      candidates: snapshot.candidates,
      unreadable: snapshot.unreadable,
    };
  }

  const savedEntries: IndexEntry[] = [];
  const importedEntries: IndexEntry[] = [];
  for (const candidate of snapshot.candidates) {
    const { origin, entry } = personalBeltEntry(candidate);
    if (origin === "saved") {
      savedEntries.push(entry);
    } else {
      importedEntries.push(entry);
    }
  }

  await index.replaceScopes([
    { scope: scopes.saved, entries: savedEntries },
    { scope: scopes.imported, entries: importedEntries },
  ]);

  return {
    status: "refreshed",
    scopes,
    candidates: snapshot.candidates,
    unreadable: [],
  };
}

/**
 * Read private, memory-only personal belt candidates from a local index,
 * preserving saved and imported origins and excluding public and tool entries.
 */
export function readPersonalBeltCandidates(
  index: Pick<LocalIndex, "all">,
): BeltCandidate[] {
  if (
    index === null ||
    typeof index !== "object" ||
    typeof index.all !== "function"
  ) {
    throw new TypeError("index must provide an all method");
  }

  const candidates: BeltCandidate[] = [];
  for (const entry of index.all()) {
    if (entry.kind.value !== "belt" || !entry.private || entry.mayBeSaved) {
      continue;
    }
    const sources = entry.sources.value;
    const origin: BeltOrigin | undefined = sources.includes("saved")
      ? "saved"
      : sources.includes("imported")
        ? "imported"
        : undefined;
    if (origin === undefined) continue;
    candidates.push({ source: origin, entry });
  }
  return candidates;
}

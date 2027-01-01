import type { LibraryEntry } from "./belt-library.ts";

export type LibraryRevisionReader = {
  list(): Promise<{
    entries: readonly LibraryEntry[];
    unreadable: readonly string[];
  }>;
};

export type LibraryRevisionSelection =
  | {
      status: "unchanged" | "revised";
      entry: LibraryEntry;
      differences: { text: boolean; version: boolean; origin: boolean };
    }
  | { status: "missing" }
  | { status: "alternative"; alternative: LibraryEntry }
  | {
      status: "incomplete";
      reason: "read-failed" | "unreadable-records";
      unreadable: readonly string[];
    };

/** Build an incomplete outcome with an independent unreadable list copy. */
export function incompleteLibraryRevisionSelection(
  reason: "read-failed" | "unreadable-records",
  unreadable: readonly string[] = [],
): Extract<LibraryRevisionSelection, { status: "incomplete" }> {
  return {
    status: "incomplete",
    reason,
    unreadable: reason === "read-failed" ? [] : [...unreadable],
  };
}

function copyLibraryEntry(entry: LibraryEntry): LibraryEntry {
  return {
    id: entry.id,
    origin: entry.origin,
    storedAt: entry.storedAt,
    name: entry.name,
    version: entry.version,
    text: entry.text,
  };
}

/** Decide the reconciliation outcome from pre-resolved exact-ID and name matches. */
export function resolveLibraryRevisionSelection(
  selected: LibraryEntry,
  current: LibraryEntry | undefined,
  alternative: LibraryEntry | undefined,
): LibraryRevisionSelection {
  if (current) {
    const entry = copyLibraryEntry(current);
    const differences = {
      text: entry.text !== selected.text,
      version: entry.version !== selected.version,
      origin: entry.origin !== selected.origin,
    };
    return {
      status:
        differences.text || differences.version || differences.origin
          ? "revised"
          : "unchanged",
      entry,
      differences,
    };
  }

  return alternative
    ? { status: "alternative", alternative: copyLibraryEntry(alternative) }
    : { status: "missing" };
}

/** Reconcile a prior selection against one read-only snapshot of the library. */
export async function reconcileLibraryRevisionSelection(
  selected: LibraryEntry,
  library: LibraryRevisionReader,
): Promise<LibraryRevisionSelection> {
  const snapshot = copyLibraryEntry(selected);
  let listing: Awaited<ReturnType<LibraryRevisionReader["list"]>>;
  try {
    listing = await library.list();
  } catch {
    return incompleteLibraryRevisionSelection("read-failed");
  }

  if (listing.unreadable.length > 0) {
    return incompleteLibraryRevisionSelection(
      "unreadable-records",
      listing.unreadable,
    );
  }

  const current = listing.entries.find((entry) => entry.id === snapshot.id);
  const alternative = current
    ? undefined
    : listing.entries.find((entry) => entry.name === snapshot.name);
  return resolveLibraryRevisionSelection(snapshot, current, alternative);
}

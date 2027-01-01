import type { LibraryEntry } from "./belt-library.ts";

export type LibraryIndividualReader = {
  readOrThrow(id: string): Promise<LibraryEntry | undefined>;
};

export type LibraryIndividualReadReconciliation =
  | { status: "unchanged"; entry: LibraryEntry }
  | { status: "new-version"; entry: LibraryEntry }
  | { status: "different-text"; entry: LibraryEntry }
  | { status: "missing" }
  | { status: "read-failed" };

function copyEntry(entry: LibraryEntry): LibraryEntry {
  return {
    id: entry.id,
    origin: entry.origin,
    storedAt: entry.storedAt,
    name: entry.name,
    version: entry.version,
    text: entry.text,
  };
}

/** Reconcile a selected library entry with a fresh read of that exact ID. */
export async function reconcileLibraryIndividualRead(
  selected: LibraryEntry,
  library: LibraryIndividualReader,
): Promise<LibraryIndividualReadReconciliation> {
  const { id, origin, version, text } = selected;
  let current: LibraryEntry | undefined;
  try {
    current = await library.readOrThrow(id);
  } catch {
    return { status: "read-failed" };
  }

  if (!current) return { status: "missing" };
  const snapshot = copyEntry(current);
  if (snapshot.id !== id || snapshot.origin !== origin) {
    return { status: "read-failed" };
  }
  if (snapshot.version !== version) {
    return { status: "new-version", entry: snapshot };
  }
  if (snapshot.text !== text) {
    return { status: "different-text", entry: snapshot };
  }
  return { status: "unchanged", entry: snapshot };
}

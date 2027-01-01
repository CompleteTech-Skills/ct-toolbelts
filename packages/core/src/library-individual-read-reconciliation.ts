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

/** Reconcile a selected library entry with a fresh read of that exact ID. */
export async function reconcileLibraryIndividualRead(
  selected: LibraryEntry,
  library: LibraryIndividualReader,
): Promise<LibraryIndividualReadReconciliation> {
  const snapshot = copyLibraryEntry(selected);
  let current: LibraryEntry | undefined;
  try {
    current = await library.readOrThrow(snapshot.id);
  } catch {
    return { status: "read-failed" };
  }

  if (!current) return { status: "missing" };
  const record = copyLibraryEntry(current);
  if (record.id !== snapshot.id) return { status: "read-failed" };
  if (record.version !== snapshot.version) {
    return { status: "new-version", entry: record };
  }
  if (record.text !== snapshot.text) {
    return { status: "different-text", entry: record };
  }
  return { status: "unchanged", entry: record };
}

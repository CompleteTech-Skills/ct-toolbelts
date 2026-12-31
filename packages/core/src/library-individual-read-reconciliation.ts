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

/** Reconcile a selected library entry with a fresh read of that exact ID. */
export async function reconcileLibraryIndividualRead(
  selected: LibraryEntry,
  library: LibraryIndividualReader,
): Promise<LibraryIndividualReadReconciliation> {
  let current: LibraryEntry | undefined;
  try {
    current = await library.readOrThrow(selected.id);
  } catch {
    return { status: "read-failed" };
  }

  if (!current) return { status: "missing" };
  if (current.version !== selected.version) {
    return { status: "new-version", entry: current };
  }
  if (current.text !== selected.text) {
    return { status: "different-text", entry: current };
  }
  return { status: "unchanged", entry: current };
}

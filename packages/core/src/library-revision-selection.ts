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

/** Reconcile a prior selection against one read-only snapshot of the library. */
export async function reconcileLibraryRevisionSelection(
  selected: LibraryEntry,
  library: LibraryRevisionReader,
): Promise<LibraryRevisionSelection> {
  let listing: Awaited<ReturnType<LibraryRevisionReader["list"]>>;
  try {
    listing = await library.list();
  } catch {
    return { status: "incomplete", reason: "read-failed", unreadable: [] };
  }

  if (listing.unreadable.length > 0) {
    return {
      status: "incomplete",
      reason: "unreadable-records",
      unreadable: [...listing.unreadable],
    };
  }

  const current = listing.entries.find((entry) => entry.id === selected.id);
  if (current) {
    const differences = {
      text: current.text !== selected.text,
      version: current.version !== selected.version,
      origin: current.origin !== selected.origin,
    };
    return {
      status:
        differences.text || differences.version || differences.origin
          ? "revised"
          : "unchanged",
      entry: current,
      differences,
    };
  }

  const alternative = listing.entries.find(
    (entry) => entry.name === selected.name,
  );
  return alternative
    ? { status: "alternative", alternative }
    : { status: "missing" };
}

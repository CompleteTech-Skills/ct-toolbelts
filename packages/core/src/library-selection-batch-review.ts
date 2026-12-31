import type { LibraryEntry } from "./belt-library.ts";
import type {
  LibraryRevisionReader,
  LibraryRevisionSelection,
} from "./library-revision-selection.ts";

/** Reconcile selections in request order against one read-only library snapshot. */
export async function reviewLibrarySelectionBatch(
  selected: readonly LibraryEntry[],
  library: LibraryRevisionReader,
): Promise<LibraryRevisionSelection[]> {
  let listing: Awaited<ReturnType<LibraryRevisionReader["list"]>>;
  try {
    listing = await library.list();
  } catch {
    return selected.map(() => ({
      status: "incomplete",
      reason: "read-failed",
      unreadable: [],
    }));
  }

  if (listing.unreadable.length > 0) {
    return selected.map(() => ({
      status: "incomplete",
      reason: "unreadable-records",
      unreadable: [...listing.unreadable],
    }));
  }

  return selected.map((selection) => {
    const current = listing.entries.find((entry) => entry.id === selection.id);
    if (current) {
      const differences = {
        text: current.text !== selection.text,
        version: current.version !== selection.version,
        origin: current.origin !== selection.origin,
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
      (entry) => entry.name === selection.name,
    );
    return alternative
      ? { status: "alternative", alternative }
      : { status: "missing" };
  });
}

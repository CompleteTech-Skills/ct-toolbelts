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

  if (selected.length === 0) {
    return [];
  }

  const byId = new Map<string, LibraryEntry>();
  const byName = new Map<string, LibraryEntry>();
  for (const entry of listing.entries) {
    if (!byId.has(entry.id)) {
      byId.set(entry.id, entry);
    }
    if (!byName.has(entry.name)) {
      byName.set(entry.name, entry);
    }
  }

  return selected.map((selection) => {
    const current = byId.get(selection.id);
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

    const alternative = byName.get(selection.name);
    return alternative
      ? { status: "alternative", alternative }
      : { status: "missing" };
  });
}

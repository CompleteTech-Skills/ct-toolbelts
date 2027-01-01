import type { LibraryEntry } from "./belt-library.ts";
import {
  incompleteLibraryRevisionSelection,
  resolveLibraryRevisionSelection,
  type LibraryRevisionReader,
  type LibraryRevisionSelection,
} from "./library-revision-selection.ts";

/** Reopen each selection in request order against the same fresh listing. */
export async function reopenLibraryBatch(
  selected: readonly LibraryEntry[],
  library: LibraryRevisionReader,
): Promise<LibraryRevisionSelection[]> {
  let listing: Awaited<ReturnType<LibraryRevisionReader["list"]>>;
  try {
    listing = await library.list();
  } catch {
    return selected.map(() =>
      incompleteLibraryRevisionSelection("read-failed"),
    );
  }

  if (listing.unreadable.length > 0) {
    return selected.map(() =>
      incompleteLibraryRevisionSelection(
        "unreadable-records",
        listing.unreadable,
      ),
    );
  }

  if (selected.length === 0) {
    return [];
  }

  const byId = new Map<string, LibraryEntry>();
  const byName = new Map<string, LibraryEntry>();
  for (const entry of listing.entries) {
    const id = entry.id;
    if (!byId.has(id)) {
      byId.set(id, entry);
    }
    const name = entry.name;
    if (!byName.has(name)) {
      byName.set(name, entry);
    }
  }

  return selected.map((entry) => {
    const current = byId.get(entry.id);
    const alternative = current ? undefined : byName.get(entry.name);
    return resolveLibraryRevisionSelection(entry, current, alternative);
  });
}

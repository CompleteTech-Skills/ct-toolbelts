import type { LibraryEntry } from "./belt-library.ts";
import {
  reconcileLibraryRevisionSelection,
  type LibraryRevisionReader,
  type LibraryRevisionSelection,
} from "./library-revision-selection.ts";

/** Reopen each selection in request order against the same fresh listing. */
export async function reopenLibraryBatch(
  selected: readonly LibraryEntry[],
  library: LibraryRevisionReader,
): Promise<LibraryRevisionSelection[]> {
  let snapshot: LibraryRevisionReader;
  try {
    const listing = await library.list();
    snapshot = { list: async () => listing };
  } catch (error) {
    // Replay the failure so the single-selection helper classifies it too.
    snapshot = {
      async list() {
        throw error;
      },
    };
  }

  return Promise.all(
    selected.map((entry) => reconcileLibraryRevisionSelection(entry, snapshot)),
  );
}

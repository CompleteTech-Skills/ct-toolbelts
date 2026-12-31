import type { LibraryEntry } from "./belt-library.ts";
import {
  compareLibraryOriginCopies,
  type LibraryOriginCopyComparison,
} from "./library-origin-copy-comparison.ts";
import {
  reconcileLibraryRevisionSelection,
  type LibraryRevisionReader,
  type LibraryRevisionSelection,
} from "./library-revision-selection.ts";

export type LibraryCopyRevisionReturnObservation = {
  selection: LibraryRevisionSelection;
  comparison?: LibraryOriginCopyComparison;
};

export type LibraryCopyRevisionReturnReader = LibraryRevisionReader & {
  get(id: string): Promise<LibraryEntry | undefined>;
  listDetailed?: Parameters<
    typeof compareLibraryOriginCopies
  >[0]["listDetailed"];
};

/** Track one selected identity across successive read-only library observations. */
export function createLibraryCopyRevisionReturn(
  selected: LibraryEntry,
  library: LibraryCopyRevisionReturnReader,
) {
  return {
    selected,
    async observe(): Promise<LibraryCopyRevisionReturnObservation> {
      const selection = await reconcileLibraryRevisionSelection(
        selected,
        library,
      );
      if (
        selection.status !== "alternative" &&
        selection.status !== "incomplete"
      ) {
        return { selection };
      }
      const comparisonLibrary =
        selection.status === "alternative"
          ? {
              ...library,
              async get(id: string) {
                const current = await library.get(id);
                return current ?? (id === selected.id ? selected : undefined);
              },
            }
          : library;
      return {
        selection,
        comparison: await compareLibraryOriginCopies(
          comparisonLibrary,
          selected.name,
        ),
      };
    },
  };
}

import type { LibraryEntry } from "../../core/src/belt-library.ts";
import {
  reconcileLibraryRevisionSelection,
  type LibraryRevisionSelection,
} from "../../core/src/library-revision-selection.ts";
import { libraryCopyContentReview } from "./library-copy-content-review.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type PairedLibraryReviewReader = {
  list(): Promise<{
    entries: readonly LibraryEntry[];
    unreadable: readonly string[];
  }>;
};

export type PairedLibraryReviewSnapshot = {
  status: "ready" | "incomplete";
  saved: LibraryRevisionSelection;
  imported: LibraryRevisionSelection;
  view: PickerView;
};

function selectionSummary(
  label: string,
  result: LibraryRevisionSelection,
): ViewNode {
  if (result.status === "incomplete") {
    return el(
      "p",
      {},
      `${label}: comparison incomplete; `,
      result.reason === "read-failed"
        ? "the library listing could not be read."
        : `unreadable records: ${result.unreadable.join(", ")}.`,
    );
  }
  if (result.status === "missing") {
    return el(
      "p",
      {},
      `${label}: the selected copy is missing from this listing.`,
    );
  }
  if (result.status === "alternative") {
    return el(
      "p",
      {},
      `${label}: the selected copy is missing. A separate ${result.alternative.origin} copy at version ${result.alternative.version} is available as an alternative; it was not selected.`,
    );
  }

  const changes: string[] = [];
  if (result.differences.origin) changes.push("origin");
  if (result.differences.text) changes.push("text");
  if (result.differences.version) changes.push("version");
  return el(
    "p",
    {},
    `${label}: ${result.status === "unchanged" ? "unchanged" : `changed in ${changes.join(", ")}`}.`,
  );
}

/** Compare both prior choices and their contents against one listing snapshot. */
export async function pairedLibraryReviewSnapshot(
  library: PairedLibraryReviewReader,
  savedSelection: LibraryEntry,
  importedSelection: LibraryEntry,
): Promise<PairedLibraryReviewSnapshot> {
  let listing:
    Awaited<ReturnType<PairedLibraryReviewReader["list"]>> | undefined;
  try {
    listing = await library.list();
  } catch {
    // Reconciliation owns the user-facing read failure state.
  }

  const snapshotReader = {
    async list() {
      if (!listing) throw new Error("Library listing unavailable");
      return listing;
    },
  };
  const [saved, imported] = await Promise.all([
    reconcileLibraryRevisionSelection(savedSelection, snapshotReader),
    reconcileLibraryRevisionSelection(importedSelection, snapshotReader),
  ]);
  const contentReader = {
    async get(id: string) {
      if (!listing || listing.unreadable.length > 0) return undefined;
      return listing?.entries.find((entry) => entry.id === id);
    },
  };
  const contents = await libraryCopyContentReview(
    contentReader,
    savedSelection.id,
    importedSelection.id,
  );
  const incomplete =
    saved.status === "incomplete" || imported.status === "incomplete";
  return {
    status: incomplete ? "incomplete" : "ready",
    saved,
    imported,
    view: {
      title: "Saved and imported belt comparison",
      body: [
        el(
          "p",
          {},
          "Both choices and content differences use one library listing.",
        ),
        selectionSummary("Saved selection", saved),
        selectionSummary("Imported selection", imported),
        contents,
      ],
      announcement: null,
    },
  };
}

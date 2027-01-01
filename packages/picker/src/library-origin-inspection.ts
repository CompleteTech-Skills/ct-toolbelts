/** Read-only inspection route for same-name library copies. */

import type { LibraryEntry } from "../../core/src/belt-library.ts";
import { libraryCopyContentReview } from "./library-copy-content-review.ts";
import { actionForm, el, type PickerView } from "./picker-view.ts";
import type { LibraryRevisionReader } from "../../core/src/library-revision-selection.ts";

export const LIBRARY_ORIGIN_INSPECT_ACTION = "library-origin-inspect";
export const LIBRARY_ORIGIN_INSPECTION_RETURN_ACTION =
  "library-origin-inspection-return";

/** Render a fresh comparison and a route back to the origin chooser. */
export async function createLibraryOriginInspectionView(
  reader: LibraryRevisionReader,
  name: string,
): Promise<PickerView> {
  const listing = await reader.list();
  const entries = listing.entries.filter((entry) => entry.name === name);
  const saved = entries.find((entry) => entry.origin === "saved");
  const imported = entries.find((entry) => entry.origin === "imported");
  const review = await libraryCopyContentReview(
    {
      async get(id) {
        const refreshed = await reader.list();
        return refreshed.entries.find((entry) => entry.id === id);
      },
    },
    saved?.id ?? "missing-saved-copy",
    imported?.id ?? "missing-imported-copy",
  );
  const body = [review];
  if (listing.unreadable.length > 0) {
    body.push(
      el(
        "p",
        { class: "error" },
        "Some library records could not be read. Return to refresh the choices.",
      ),
    );
  }
  body.push(
    actionForm(
      LIBRARY_ORIGIN_INSPECTION_RETURN_ACTION,
      { name },
      el("button", { type: "submit" }, "Return to copy choices"),
    ),
  );
  return {
    title: "Inspect library copies",
    body,
    announcement: "Saved and imported copies compared.",
  };
}

export function libraryOriginInspectionRoute(entry: LibraryEntry) {
  return actionForm(
    LIBRARY_ORIGIN_INSPECT_ACTION,
    { inspectedOrigin: entry.origin },
    el("button", { type: "submit" }, `Inspect ${entry.origin} and other copy`),
  );
}

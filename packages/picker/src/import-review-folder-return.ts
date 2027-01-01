/** Restore a folder reading position after an import preview is regenerated. */

import type { ImportResult } from "../../core/src/import-preview.ts";
import {
  importReviewView,
  type ImportPreviewResult,
  type ImportReviewScreenOptions,
} from "./import-review-screen.ts";
import {
  buildImportFolderDestinations,
  importReviewFolderNavigationView,
  type ImportFolderDestination,
} from "./import-review-folder-navigation.ts";
import {
  compareImportPreviews,
  type ImportRevisionComparison,
} from "./import-revision-review-diff.ts";
import type { PickerView } from "./picker-view.ts";

export type ImportReviewFolderLocation = Pick<
  ImportFolderDestination,
  "repo" | "path" | "commit"
>;

export type ImportReviewFolderReturnResult =
  | {
      readonly status: "restored";
      readonly destination: ImportFolderDestination;
      readonly comparison: ImportRevisionComparison;
      readonly message: string;
      readonly view: PickerView;
    }
  | {
      readonly status: "overview";
      readonly message: string;
      readonly view: PickerView;
    }
  | {
      readonly status: "unavailable";
      readonly message: string;
      readonly view: PickerView;
    };

function previewOptions(
  options: ImportReviewScreenOptions | undefined,
  notice: string,
): ImportReviewScreenOptions {
  return { ...options, notice };
}

/**
 * Return to the same repository and relative path in a regenerated preview.
 * Name, provider, commit and row position may change without changing location.
 */
export function restoreImportReviewFolder(
  previous: ImportPreviewResult,
  current: ImportResult,
  location: ImportReviewFolderLocation,
  options?: ImportReviewScreenOptions,
): ImportReviewFolderReturnResult {
  if (current.status !== "preview") {
    const detail =
      current.status === "failed"
        ? current.message
        : "The replacement document is invalid.";
    const message = `The replacement document could not be previewed. ${detail}`;
    return {
      status: "unavailable",
      message,
      view: importReviewView(current, previewOptions(options, message)),
    };
  }

  const comparison = compareImportPreviews(previous, current);
  const destinations = buildImportFolderDestinations(current.rows);
  const matchingLocations = destinations.filter(
    (candidate) =>
      candidate.repo === location.repo && candidate.path === location.path,
  );
  const exactPin = matchingLocations.find(
    (candidate) => candidate.commit === location.commit,
  );
  const revisedPin = comparison.changed.find(
    (change) =>
      change.kind === "skill" &&
      change.repo === location.repo &&
      change.path === location.path &&
      change.previousCommit === location.commit,
  );
  const destination =
    exactPin ??
    (revisedPin?.kind === "skill"
      ? matchingLocations.find(
          (candidate) =>
            candidate.commit === revisedPin.currentCommit &&
            candidate.provider === revisedPin.currentProvider,
        )
      : undefined) ??
    (matchingLocations.length === 1 ? matchingLocations[0] : undefined);

  if (destination === undefined) {
    const message =
      "Returned to import review overview. The folder is no longer in the current preview.";
    return {
      status: "overview",
      message,
      view: importReviewFolderNavigationView(
        current,
        previewOptions(options, message),
      ),
    };
  }

  const commitChanged = destination.commit !== location.commit;
  const message = commitChanged
    ? `Returned to ${destination.path}. Its commit changed from ${location.commit} to ${destination.commit}.`
    : `Returned to ${destination.path} in the current preview.`;
  return {
    status: "restored",
    destination,
    comparison,
    message,
    view: importReviewFolderNavigationView(current, {
      ...previewOptions(options, message),
      selectedDestinationId: destination.id,
    }),
  };
}

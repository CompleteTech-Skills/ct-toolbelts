/** Review portability warnings for matching saved and imported library copies. */

import type { BeltOrigin } from "../../core/src/belt-library.ts";
import type { LibraryOriginCopyComparison } from "../../core/src/library-origin-copy-comparison.ts";
import {
  reviewExportPortability,
  type ExportPortabilityPreflightResult,
  type RepositoryVisibilityFacts,
} from "./export-portability-preflight.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type ExportWarningLibraryCopiesReview = {
  readonly status: "reviewed";
  readonly selectedOrigin: BeltOrigin;
  readonly selected: ExportPortabilityPreflightResult;
  readonly otherOrigin: BeltOrigin;
  readonly other: ExportPortabilityPreflightResult | null;
  readonly readOnly: true;
  readonly exported: false;
};

export type ExportWarningLibraryCopiesUnavailable = {
  readonly status: "unavailable";
  readonly selectedOrigin: BeltOrigin;
  readonly selected: null;
  readonly otherOrigin: BeltOrigin;
  readonly other: null;
  readonly message: string;
  readonly readOnly: true;
  readonly exported: false;
};

export type ExportWarningLibraryCopiesResult =
  ExportWarningLibraryCopiesReview | ExportWarningLibraryCopiesUnavailable;

/** Review matching copies separately, keeping the caller's selection first. */
export function reviewExportWarningsForLibraryCopies(
  comparison: LibraryOriginCopyComparison,
  selectedOrigin: BeltOrigin,
  repositoryVisibility?: RepositoryVisibilityFacts,
): ExportWarningLibraryCopiesResult {
  const otherOrigin: BeltOrigin =
    selectedOrigin === "saved" ? "imported" : "saved";
  const selectedCopy = comparison[selectedOrigin];
  const otherCopy = comparison[otherOrigin];
  if (selectedCopy.status !== "present") {
    return Object.freeze({
      status: "unavailable",
      selectedOrigin,
      selected: null,
      otherOrigin,
      other: null,
      message: `The selected ${selectedOrigin} copy is ${selectedCopy.status}; portability warnings cannot be reviewed for it.`,
      readOnly: true,
      exported: false,
    });
  }

  const selected = reviewExportPortability({
    entry: {
      id: selectedCopy.id,
      origin: selectedCopy.origin,
      name: selectedCopy.name,
      version: selectedCopy.version,
      storedAt: selectedCopy.storedAt,
      belt: selectedCopy.belt,
    },
    repositoryVisibility,
  });
  const other =
    otherCopy.status === "present"
      ? reviewExportPortability({
          entry: {
            id: otherCopy.id,
            origin: otherCopy.origin,
            name: otherCopy.name,
            version: otherCopy.version,
            storedAt: otherCopy.storedAt,
            belt: otherCopy.belt,
          },
          repositoryVisibility,
        })
      : null;
  return Object.freeze({
    status: "reviewed",
    selectedOrigin,
    selected,
    otherOrigin,
    other,
    readOnly: true,
    exported: false,
  });
}

function warningSection(
  heading: string,
  emptyText: string,
  review: ExportPortabilityPreflightResult | null,
): ViewNode {
  const warnings = review?.status === "warnings" ? review.warnings : [];
  return el(
    "section",
    {},
    el("h2", {}, heading),
    warnings.length === 0
      ? el("p", {}, emptyText)
      : el(
          "ul",
          {},
          ...warnings.map((warning) => el("li", {}, warning.message)),
        ),
  );
}

/** Render selected-copy warnings first, with other-copy ownership explicit. */
export function renderExportWarningLibraryCopies(
  result: ExportWarningLibraryCopiesResult,
): PickerView {
  const title = "Export portability warnings for matching library copies";
  if (result.status === "unavailable") {
    return {
      title,
      body: [el("p", {}, result.message)],
      announcement: result.message,
    };
  }

  const selectedLabel = `Selected ${result.selectedOrigin} copy`;
  return {
    title,
    body: [
      el(
        "p",
        {},
        `${selectedLabel}: ${result.selected.entryName} ${result.selected.entryVersion}.`,
      ),
      warningSection(
        `Warnings for selected ${result.selectedOrigin} copy`,
        `No warnings in the selected ${result.selectedOrigin} copy.`,
        result.selected,
      ),
      el(
        "p",
        {},
        result.other
          ? `Other ${result.otherOrigin} copy: ${result.other.entryName} ${result.other.entryVersion}. The following warnings belong only to this copy; they do not apply to the selected copy.`
          : `The other ${result.otherOrigin} copy is unavailable for portability review.`,
      ),
      warningSection(
        `Warnings only in the other ${result.otherOrigin} copy`,
        `No warnings in the other ${result.otherOrigin} copy.`,
        result.other,
      ),
      el(
        "p",
        {},
        "Each copy has its own portability review. No warnings are combined, and neither copy is marked shareable by this review. Nothing was exported.",
      ),
    ],
    announcement: `${selectedLabel} reviewed first. ${result.selected.warnings.length} selected-copy warning(s).`,
  };
}

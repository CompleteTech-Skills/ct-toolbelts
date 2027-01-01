/**
 * Read-only license presentation for export portability preflight reviews.
 *
 * Uses the selected library entry, its portability review, and an optional
 * existing saved/imported copy comparison without modifying any document.
 * Never infers terms for linked skills or tool servers, never relicenses a
 * belt, and never performs export or transfer.
 */

import type { BeltOrigin } from "../../core/src/belt-library.ts";
import type { LibraryOriginCopyComparison } from "../../core/src/library-origin-copy-comparison.ts";
import {
  verifyExportPreflightRevision,
  type ExportPortabilityPreflightResult,
  type ExportPortabilityWarning,
  type RepositoryVisibilityFacts,
  type SelectedLibraryEntry,
} from "./export-portability-preflight.ts";
import {
  compareCopyExportWarnings,
  type ExportWarningCopyProvenanceResult,
} from "./export-warning-copy-provenance.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export const NO_LICENSE_SUPPLIED_LABEL = "No license supplied";
export const LINKED_ITEMS_LICENSE_NOTE =
  "Linked skills and tool servers keep their own terms; no terms are inferred for them.";

export type ExportLicenseDeclaration =
  | {
      readonly status: "declared";
      readonly value: string;
      readonly label: string;
    }
  | {
      readonly status: "not_supplied";
      readonly value: null;
      readonly label: typeof NO_LICENSE_SUPPLIED_LABEL;
    };

export type NamesakeLicenseRelation =
  | "not_compared"
  | "matches"
  | "omitted_on_selected"
  | "omitted_on_counterpart"
  | "both_omitted"
  | "different";

export type NamesakeLicenseComparison = {
  readonly relation: NamesakeLicenseRelation;
  readonly selectedOrigin: BeltOrigin;
  readonly selectedVersion: string;
  readonly selectedLicense: ExportLicenseDeclaration;
  readonly counterpartOrigin: BeltOrigin | null;
  readonly counterpartVersion: string | null;
  readonly counterpartLicense: ExportLicenseDeclaration | null;
  readonly message: string;
};

export type ExportLicenseReview = {
  readonly status: "clear" | "warnings" | "cancelled" | "stale";
  readonly exported: false;
  readonly readOnly: true;
  readonly entryId: string;
  readonly entryOrigin: BeltOrigin;
  readonly entryName: string;
  readonly entryVersion: string;
  readonly entryRevision: string;
  readonly license: ExportLicenseDeclaration;
  readonly warnings: readonly ExportPortabilityWarning[];
  readonly hasWarnings: boolean;
  readonly summary: string;
  readonly licenseComparison: NamesakeLicenseComparison;
  readonly linkedItemsNote: string;
  readonly plainText: string;
};

export function readDeclaredBeltLicense(
  license: string | null | undefined,
): ExportLicenseDeclaration {
  if (typeof license === "string" && license.trim().length > 0) {
    return Object.freeze({
      status: "declared",
      value: license,
      label: license,
    });
  }
  return Object.freeze({
    status: "not_supplied",
    value: null,
    label: NO_LICENSE_SUPPLIED_LABEL,
  });
}

function counterpartFromComparison(
  selectedOrigin: BeltOrigin,
  comparison:
    LibraryOriginCopyComparison | ExportWarningCopyProvenanceResult | undefined,
): {
  readonly origin: BeltOrigin;
  readonly version: string;
  readonly license: string | null;
} | null {
  if (!comparison) return null;
  const otherOrigin: BeltOrigin =
    selectedOrigin === "saved" ? "imported" : "saved";

  if ("savedReview" in comparison || "importedReview" in comparison) {
    const provenance = comparison as ExportWarningCopyProvenanceResult;
    const otherReview =
      otherOrigin === "saved"
        ? provenance.savedReview
        : provenance.importedReview;
    if (!otherReview) return null;
    return {
      origin: otherReview.entryOrigin,
      version: otherReview.entryVersion,
      license: otherReview.entryLicense,
    };
  }

  const state = (comparison as LibraryOriginCopyComparison)[otherOrigin];
  if (state.status !== "present") return null;
  return {
    origin: state.origin,
    version: state.belt.version,
    license: typeof state.belt.license === "string" ? state.belt.license : null,
  };
}

function compareWithNamesake(
  entry: SelectedLibraryEntry,
  selectedLicense: ExportLicenseDeclaration,
  comparison:
    LibraryOriginCopyComparison | ExportWarningCopyProvenanceResult | undefined,
): NamesakeLicenseComparison {
  const counterpart = counterpartFromComparison(entry.origin, comparison);
  if (!counterpart) {
    return Object.freeze({
      relation: "not_compared",
      selectedOrigin: entry.origin,
      selectedVersion: entry.belt.version,
      selectedLicense,
      counterpartOrigin: null,
      counterpartVersion: null,
      counterpartLicense: null,
      message: "No counterpart namesake copy was compared.",
    });
  }

  const counterpartLicense = readDeclaredBeltLicense(counterpart.license);
  const selectedLabel = selectedLicense.label;
  const counterpartLabel = counterpartLicense.label;

  let relation: NamesakeLicenseRelation;
  let message: string;
  if (
    selectedLicense.status === "not_supplied" &&
    counterpartLicense.status === "not_supplied"
  ) {
    relation = "both_omitted";
    message = `Neither the selected ${entry.origin} copy nor the ${counterpart.origin} copy supplied a belt license.`;
  } else if (
    selectedLicense.status === "not_supplied" &&
    counterpartLicense.status === "declared"
  ) {
    relation = "omitted_on_selected";
    message = `The selected ${entry.origin} copy omits the license field; the ${counterpart.origin} copy declares: ${counterpartLabel}.`;
  } else if (
    selectedLicense.status === "declared" &&
    counterpartLicense.status === "not_supplied"
  ) {
    relation = "omitted_on_counterpart";
    message = `The selected ${entry.origin} copy declares: ${selectedLabel}; the ${counterpart.origin} copy omits the license field.`;
  } else if (selectedLicense.value === counterpartLicense.value) {
    relation = "matches";
    message = `Both the selected ${entry.origin} copy and the ${counterpart.origin} copy declare: ${selectedLabel}.`;
  } else {
    relation = "different";
    message = `The selected ${entry.origin} copy declares: ${selectedLabel}; the ${counterpart.origin} copy declares a different license: ${counterpartLabel}.`;
  }

  return Object.freeze({
    relation,
    selectedOrigin: entry.origin,
    selectedVersion: entry.belt.version,
    selectedLicense,
    counterpartOrigin: counterpart.origin,
    counterpartVersion: counterpart.version,
    counterpartLicense,
    message,
  });
}

function buildPlainText(
  entry: SelectedLibraryEntry,
  license: ExportLicenseDeclaration,
  licenseComparison: NamesakeLicenseComparison,
  summary: string,
  warnings: readonly ExportPortabilityWarning[],
): string {
  const lines = [
    `Selected origin: ${entry.origin}`,
    `Belt version: ${entry.belt.version}`,
    `Belt license: ${license.label}`,
  ];
  if (licenseComparison.relation !== "not_compared") {
    lines.push(`Namesake license comparison: ${licenseComparison.message}`);
  }
  lines.push(LINKED_ITEMS_LICENSE_NOTE);
  lines.push(summary);
  for (const warning of warnings) {
    lines.push(warning.message);
  }
  return lines.join("\n");
}

/**
 * Combine a selected entry, an existing portability preflight review, and an
 * optional namesake copy comparison into a read-only license-aware review.
 */
export function buildExportLicenseReview(
  entry: SelectedLibraryEntry,
  review: ExportPortabilityPreflightResult,
  comparison?: LibraryOriginCopyComparison | ExportWarningCopyProvenanceResult,
): ExportLicenseReview {
  const check = verifyExportPreflightRevision(review, entry);
  const license = readDeclaredBeltLicense(entry.belt.license);
  const licenseComparison = compareWithNamesake(entry, license, comparison);

  if (!check.ok) {
    const status = check.reason === "cancelled" ? "cancelled" : "stale";
    const warnings = Object.freeze([] as const);
    return Object.freeze({
      status,
      exported: false,
      readOnly: true,
      entryId: entry.id,
      entryOrigin: entry.origin,
      entryName: entry.name,
      entryVersion: entry.belt.version,
      entryRevision: check.currentRevision,
      license,
      warnings,
      hasWarnings: false,
      summary: check.message,
      licenseComparison,
      linkedItemsNote: LINKED_ITEMS_LICENSE_NOTE,
      plainText: buildPlainText(
        entry,
        license,
        licenseComparison,
        check.message,
        warnings,
      ),
    });
  }

  const warnings = Object.freeze([...review.warnings]);
  const summary = review.summary;
  return Object.freeze({
    status: review.status === "cancelled" ? "cancelled" : review.status,
    exported: false,
    readOnly: true,
    entryId: entry.id,
    entryOrigin: entry.origin,
    entryName: entry.name,
    entryVersion: entry.belt.version,
    entryRevision: check.revision,
    license,
    warnings,
    hasWarnings: warnings.length > 0,
    summary,
    licenseComparison,
    linkedItemsNote: LINKED_ITEMS_LICENSE_NOTE,
    plainText: buildPlainText(
      entry,
      license,
      licenseComparison,
      summary,
      warnings,
    ),
  });
}

/**
 * Review a selected origin inside an existing library copy comparison while
 * reusing compareCopyExportWarnings for both copies.
 */
export function reviewExportLicenseWithComparison(
  comparison: LibraryOriginCopyComparison,
  selectedOrigin: BeltOrigin,
  options: { readonly repositoryVisibility?: RepositoryVisibilityFacts } = {},
): ExportLicenseReview | null {
  const state = comparison[selectedOrigin];
  if (state.status !== "present") return null;

  const provenance = compareCopyExportWarnings(comparison, options);
  const review =
    selectedOrigin === "saved"
      ? provenance.savedReview
      : provenance.importedReview;
  if (!review) return null;

  const entry: SelectedLibraryEntry = {
    id: state.id,
    origin: state.origin,
    name: state.name,
    version: state.version,
    storedAt: state.storedAt,
    belt: state.belt,
  };
  return buildExportLicenseReview(entry, review, provenance);
}

/**
 * Render the license-aware portability preflight review as read-only plain text
 * view nodes without adding actions, links, or export controls.
 */
export function renderExportLicenseReview(
  review: ExportLicenseReview,
): PickerView {
  const details: ViewNode[] = [
    el("dt", {}, "Selected origin"),
    el("dd", {}, review.entryOrigin),
    el("dt", {}, "Belt version"),
    el("dd", {}, review.entryVersion),
    el("dt", {}, "Belt license"),
    el("dd", {}, review.license.label),
  ];

  const body: ViewNode[] = [el("dl", {}, ...details)];
  if (review.licenseComparison.relation !== "not_compared") {
    body.push(el("p", {}, review.licenseComparison.message));
  }
  body.push(el("p", {}, review.linkedItemsNote));
  body.push(el("p", {}, review.summary));

  if (review.warnings.length > 0) {
    body.push(
      el(
        "ul",
        {},
        ...review.warnings.map((warning) => el("li", {}, warning.message)),
      ),
    );
  }

  return {
    title: "Export portability review",
    body,
    announcement: `${review.entryOrigin} belt version ${review.entryVersion}. License: ${review.license.label}. ${review.summary}`,
  };
}

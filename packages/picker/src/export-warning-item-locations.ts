/** Locate portability warnings in the exact selected belt revision. */

import type { SelectedLibraryEntry } from "./export-portability-preflight.ts";
import {
  verifyExportPreflightRevision,
  type ExportPortabilityPreflightResult,
  type ExportPortabilityWarning,
} from "./export-portability-preflight.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type ExportWarningItemLocation = {
  readonly itemPosition: number;
  readonly warning: ExportPortabilityWarning;
  readonly skill: {
    readonly folder: string;
    readonly pin: string;
    readonly visibility: "private" | "unknown";
  } | null;
  readonly affectedToolPositions: readonly number[];
};

export type ExportWarningItemLocations =
  | {
      readonly status: "matched";
      readonly entryRevision: string;
      readonly locations: readonly ExportWarningItemLocation[];
      readonly readOnly: true;
      readonly exported: false;
    }
  | {
      readonly status: "cancelled" | "stale";
      readonly locations: readonly [];
      readonly readOnly: true;
      readonly exported: false;
      readonly message: string;
    };

function hasNonBlankText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Bind each warning to its belt item and one-based tool positions. A revision
 * mismatch or cancellation returns no locations, so old positions cannot leak.
 */
export function locateExportWarningsInSelectedBelt(
  review: ExportPortabilityPreflightResult,
  selectedEntry: SelectedLibraryEntry,
): ExportWarningItemLocations {
  const check = verifyExportPreflightRevision(review, selectedEntry);
  if (!check.ok) {
    return Object.freeze({
      status: check.reason === "cancelled" ? "cancelled" : "stale",
      locations: Object.freeze([] as const),
      readOnly: true,
      exported: false,
      message: check.message,
    });
  }

  const locations: ExportWarningItemLocation[] = [];
  let warningIndex = 0;
  for (const [itemIndex, item] of selectedEntry.belt.items.entries()) {
    const warning = review.warnings[warningIndex];
    if (!warning) break;

    if (item.kind === "skill") {
      if (
        (warning.code === "private_repository_skill" ||
          warning.code === "unknown_repository_visibility") &&
        warning.skillName === item.name &&
        warning.repo === item.repo &&
        warning.path === item.path &&
        warning.commit === item.commit
      ) {
        locations.push({
          itemPosition: itemIndex + 1,
          warning,
          skill: {
            folder: item.path,
            pin: item.commit,
            visibility: warning.visibility,
          },
          affectedToolPositions: Object.freeze([]),
        });
        warningIndex += 1;
      }
      continue;
    }

    const hasPackage = hasNonBlankText(item.package);
    const hasUrl = hasNonBlankText(item.url);
    const originKind =
      hasPackage && hasUrl
        ? "conflicting"
        : hasPackage || hasUrl
          ? null
          : "missing";
    if (
      warning.code === "non_portable_server_origin" &&
      warning.server === item.server &&
      warning.originKind === originKind
    ) {
      const affectedToolPositions = warning.affectedTools.flatMap(
        (name, warningToolIndex) => {
          const position = item.tools.findIndex(
            (tool, toolIndex) =>
              toolIndex >= warningToolIndex && tool.name === name,
          );
          return position < 0 ? [] : [position + 1];
        },
      );
      locations.push({
        itemPosition: itemIndex + 1,
        warning,
        skill: null,
        affectedToolPositions: Object.freeze(affectedToolPositions),
      });
      warningIndex += 1;
    }
  }

  if (warningIndex !== review.warnings.length) {
    return Object.freeze({
      status: "stale",
      locations: Object.freeze([] as const),
      readOnly: true,
      exported: false,
      message:
        "Warning details do not match the selected belt. Re-review before continuing.",
    });
  }

  return Object.freeze({
    status: "matched",
    entryRevision: check.revision,
    locations: Object.freeze(locations),
    readOnly: true,
    exported: false,
  });
}

/** Render warning locations without adding actions or changing the selection. */
export function renderExportWarningItemLocations(
  result: ExportWarningItemLocations,
): PickerView {
  if (result.status !== "matched") {
    return {
      title: "Export portability warning locations",
      body: [el("p", {}, result.message)],
      announcement: result.message,
    };
  }
  const body: ViewNode[] = [
    el(
      "p",
      {},
      result.locations.length === 0
        ? "No portability warnings for this selected belt revision. Nothing was exported."
        : `${result.locations.length} portability warning(s), in belt item order. Nothing was exported.`,
    ),
  ];
  for (const location of result.locations) {
    const warning = location.warning;
    const details =
      location.skill === null
        ? `Affected tool positions: ${location.affectedToolPositions.length ? location.affectedToolPositions.join(", ") : "none"}.`
        : `Folder: ${location.skill.folder}. Pin: ${location.skill.pin}. Repository visibility: ${location.skill.visibility}.`;
    body.push(
      el(
        "p",
        {},
        `Belt item ${location.itemPosition}: ${warning.message} ${details}`,
      ),
    );
  }
  return {
    title: "Export portability warning locations",
    body,
    announcement:
      result.locations.length === 0
        ? "No portability warnings for this selected belt revision."
        : `${result.locations.length} portability warning(s) located in belt item order.`,
  };
}

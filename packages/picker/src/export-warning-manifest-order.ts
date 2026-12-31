import type { BeltItem } from "../../core/src/belt-reader.ts";
import type {
  ExportPortabilityReview,
  ExportPortabilityWarning,
  SelectedLibraryEntry,
} from "./export-portability-preflight.ts";
import { computeExportEntryRevision } from "./export-portability-preflight.ts";

export type ExportWarningManifestRow =
  | {
      readonly kind: "skill";
      readonly itemIndex: number;
      readonly name: string;
      readonly repo: string;
      readonly path: string;
      readonly version: string;
      readonly visibility: "public" | "private" | "unknown";
      readonly warning?: ExportPortabilityWarning;
    }
  | {
      readonly kind: "tool";
      readonly itemIndex: number;
      readonly server: string;
      readonly name: string;
      readonly version: string;
      readonly warning?: ExportPortabilityWarning;
    };

function warningForSkill(
  review: ExportPortabilityReview,
  item: Extract<BeltItem, { kind: "skill" }>,
): ExportPortabilityWarning | undefined {
  return review.warnings.find(
    (warning) =>
      (warning.code === "private_repository_skill" ||
        warning.code === "unknown_repository_visibility") &&
      warning.repo === item.repo &&
      warning.path === item.path &&
      warning.commit === item.commit,
  );
}

function warningForServer(
  review: ExportPortabilityReview,
  server: string,
): ExportPortabilityWarning | undefined {
  return review.warnings.find(
    (warning) =>
      warning.code === "non_portable_server_origin" &&
      warning.server === server,
  );
}

/** Build an ordered, read-only view of the rows represented by a portability review. */
export function buildExportWarningManifestOrder(
  entry: SelectedLibraryEntry,
  review: ExportPortabilityReview,
): readonly ExportWarningManifestRow[] {
  if (
    review.entryId !== entry.id ||
    review.entryRevision !== computeExportEntryRevision(entry)
  ) {
    throw new Error(
      "Export portability review does not match the selected entry.",
    );
  }

  const rows: ExportWarningManifestRow[] = [];
  entry.belt.items.forEach((item, itemIndex) => {
    if (item.kind === "skill") {
      const reviewedSkill = review.skills.find(
        (candidate) =>
          candidate.name === item.name &&
          candidate.repo === item.repo &&
          candidate.path === item.path &&
          candidate.commit === item.commit,
      );
      if (!reviewedSkill) {
        throw new Error(
          `Portability review is missing skill item ${itemIndex}.`,
        );
      }
      const warning = warningForSkill(review, item);
      rows.push({
        kind: "skill",
        itemIndex,
        name: item.name,
        repo: item.repo,
        path: item.path,
        version: item.commit,
        visibility: reviewedSkill.visibility,
        ...(warning ? { warning } : {}),
      });
      return;
    }

    const warning = warningForServer(review, item.server);
    for (const tool of item.tools) {
      rows.push({
        kind: "tool",
        itemIndex,
        server: item.server,
        name: tool.name,
        version: tool.fingerprint,
        ...(warning ? { warning } : {}),
      });
    }
  });

  return Object.freeze(rows.map((row) => Object.freeze(row)));
}

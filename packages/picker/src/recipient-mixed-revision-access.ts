/** Revision details for unavailable skill rows in a mixed recipient preview. */

import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import {
  recipientImportRowStatusView,
  type RecipientImportRowStatusReview,
  type RecipientImportSkillRow,
} from "./recipient-import-row-status.ts";

export type RecipientMixedRevisionReason =
  "repo-no-access" | "repo-not-checked";

export type RecipientMixedRevisionFolder = Pick<
  RecipientImportSkillRow,
  "rowPosition" | "name" | "path"
>;

export type RecipientMixedRevision = {
  readonly commit: string;
  readonly folders: readonly RecipientMixedRevisionFolder[];
};

export type RecipientMixedRevisionRepository = {
  readonly repo: string;
  readonly revisions: readonly RecipientMixedRevision[];
};

export type RecipientMixedRevisionAccessGroup = {
  readonly reason: RecipientMixedRevisionReason;
  readonly repositories: readonly RecipientMixedRevisionRepository[];
};

/** Group existing unavailable rows by reason, repository, and full commit ID. */
export function groupRecipientMixedRevisionAccess(
  review: RecipientImportRowStatusReview,
): RecipientMixedRevisionAccessGroup[] {
  const result: RecipientMixedRevisionAccessGroup[] = [];
  for (const reason of ["repo-no-access", "repo-not-checked"] as const) {
    const byRepo = new Map<
      string,
      Map<string, RecipientMixedRevisionFolder[]>
    >();
    for (const row of review.rows) {
      if (
        row.kind !== "skill" ||
        row.status !== "unavailable" ||
        row.reason !== reason
      ) {
        continue;
      }
      const revisions = byRepo.get(row.repo) ?? new Map();
      const folders = revisions.get(row.commit) ?? [];
      folders.push({
        rowPosition: row.rowPosition,
        name: row.name,
        path: row.path,
      });
      revisions.set(row.commit, folders);
      byRepo.set(row.repo, revisions);
    }
    if (byRepo.size === 0) continue;
    result.push({
      reason,
      repositories: [...byRepo].map(([repo, revisions]) => ({
        repo,
        revisions: [...revisions].map(([commit, folders]) => ({
          commit,
          folders,
        })),
      })),
    });
  }
  return result;
}

function renderRevision(revision: RecipientMixedRevision): ViewNode {
  return el(
    "section",
    {},
    el("h5", {}, "Commit ", el("code", {}, revision.commit)),
    el(
      "ul",
      {},
      ...revision.folders.map(({ rowPosition, name, path }) =>
        el(
          "li",
          {},
          `Row ${rowPosition} — `,
          el("strong", {}, name),
          " in ",
          el("code", {}, path),
        ),
      ),
    ),
  );
}

function renderGroup(group: RecipientMixedRevisionAccessGroup): ViewNode {
  const heading =
    group.reason === "repo-no-access"
      ? "Repository access unavailable"
      : "Repository access unknown (could not be checked)";
  return el(
    "section",
    {},
    el("h3", {}, heading),
    ...group.repositories.map(({ repo, revisions }) =>
      el(
        "section",
        {},
        el("h4", {}, el("code", {}, repo)),
        ...revisions.map(renderRevision),
      ),
    ),
  );
}

/** Add grouped unavailable pins while retaining the preview's existing choices. */
export function recipientMixedRevisionAccessView(
  review: RecipientImportRowStatusReview,
): PickerView {
  const base = recipientImportRowStatusView(review);
  const groups = groupRecipientMixedRevisionAccess(review);
  if (groups.length === 0) return base;

  const body = [...base.body];
  body.splice(
    body.length - review.availability.choices.length,
    0,
    el(
      "section",
      { "aria-label": "Unavailable repository revisions" },
      el("h2", {}, "Unavailable repository revisions"),
      ...groups.map(renderGroup),
    ),
  );
  return { ...base, body };
}

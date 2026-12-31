import type { ImportResult, ImportRow } from "../../core/src/import-preview.ts";
import {
  groupImportRepositoryRevisions,
  type ImportRepositoryRevision,
} from "./import-repository-revision-spread.ts";
import {
  importReviewView,
  type ImportReviewScreenOptions,
} from "./import-review-screen.ts";
import { el, type PickerView, type ViewElement } from "./picker-view.ts";

function renderCommit(
  revision: ImportRepositoryRevision,
  rows: readonly ImportRow[],
): ViewElement[] {
  const skills = revision.occurrences.map(({ rowPosition, folder }) => {
    // Positions refer to the full preview, including one row per named tool.
    const row = rows[rowPosition - 1];
    if (row.kind !== "skill")
      throw new Error("Expected a skill in the revision group");
    return el(
      "li",
      {},
      `Preview row ${rowPosition} — `,
      el("strong", {}, row.name),
      " in ",
      el("code", {}, folder),
    );
  });
  return [
    el("h5", {}, "Commit ", el("code", {}, revision.commit)),
    el("ul", {}, ...skills),
  ];
}

/** Describe the pins in one preview without consulting repository history. */
export function importReviewPinSharingSection(
  result: ImportResult,
): ViewElement | null {
  if (result.status !== "preview") return null;
  const groups = groupImportRepositoryRevisions(result.rows);
  if (groups.length === 0) return null;

  const heading = "Skill pins by repository";
  return el(
    "section",
    { "aria-label": heading },
    el("h3", {}, heading),
    el("p", {}, "Groups follow preview order. Commit IDs do not indicate age."),
    ...groups.map(({ repository, revisions }) =>
      el(
        "section",
        {},
        el("h4", {}, el("code", {}, repository)),
        el(
          "p",
          {},
          revisions.length === 1
            ? "1 pinned commit."
            : `These skills are pinned to ${revisions.length} different commits.`,
        ),
        ...revisions.flatMap((revision) => renderCommit(revision, result.rows)),
      ),
    ),
  );
}

/** Keep the complete item table and the original preview-bound actions. */
export function importReviewPinSharingView(
  result: ImportResult,
  options?: ImportReviewScreenOptions,
): PickerView {
  const review = importReviewView(result, options);
  const section = importReviewPinSharingSection(result);
  if (section === null) return review;

  const body = [...review.body];
  const firstForm = body.findIndex(
    (node) => typeof node !== "string" && node.tag === "form",
  );
  body.splice(firstForm === -1 ? body.length : firstForm, 0, section);
  return { ...review, body };
}

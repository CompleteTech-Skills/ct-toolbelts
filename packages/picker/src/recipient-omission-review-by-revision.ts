import type { RecipientFacts } from "../../core/src/unavailable-items.ts";
import {
  groupImportRepositoryRevisions,
  type ImportRepositoryRevision,
} from "./import-repository-revision-spread.ts";
import type { ImportPreviewResult } from "./import-review-screen.ts";
import {
  el,
  type ActionValues,
  type PickerView,
  type ViewElement,
} from "./picker-view.ts";
import {
  recipientImportRowStatusView,
  recheckRecipientImportRowStatusAction,
  type RecipientImportRowStatusRecheckResult,
  type RecipientImportRowStatusReview,
  type RecipientImportSkillRow,
} from "./recipient-import-row-status.ts";

function folderRow(row: RecipientImportSkillRow): ViewElement {
  const outcome =
    row.status === "available"
      ? "Available"
      : row.reason === "repo-no-access"
        ? "Left out. Access unavailable for this pin."
        : "Left out. Access could not be checked for this pin.";
  return el(
    "li",
    {},
    `Row ${row.rowPosition} — `,
    el("strong", {}, row.name),
    " in ",
    el("code", {}, row.path),
    " — ",
    outcome,
  );
}

function revisionSection(
  { commit, occurrences }: ImportRepositoryRevision,
  review: RecipientImportRowStatusReview,
): ViewElement {
  // Occurrences are one-based preview positions, including every named tool.
  const folders = occurrences.map(({ rowPosition }) => {
    const row = review.rows[rowPosition - 1];
    if (row.kind !== "skill") throw new Error("Expected a skill preview row");
    return row;
  });
  const available = folders.filter((row) => row.status === "available").length;
  return el(
    "section",
    {},
    el("h5", {}, "Commit ", el("code", {}, commit)),
    el(
      "p",
      {},
      `${folders.length - available} left out, ${available} available`,
    ),
    el("ul", {}, ...folders.map(folderRow)),
  );
}

/** Group the same cleaned preview rows used for choices, without asking for access again. */
function withRevisionReview(
  view: PickerView,
  review: RecipientImportRowStatusReview,
): PickerView {
  if (review.counts.omittedSkills === 0) return view;

  const groups = groupImportRepositoryRevisions(review.rows);
  const heading = "Skill folders by revision";
  const section = el(
    "section",
    { "aria-label": heading },
    el("h3", {}, heading),
    el(
      "p",
      {},
      "Each result applies only to the listed folder at its pinned commit.",
    ),
    ...groups.map(({ repository, revisions }) =>
      el(
        "section",
        {},
        el("h4", {}, el("code", {}, repository)),
        ...revisions.map((revision) => revisionSection(revision, review)),
      ),
    ),
  );

  const body = [...view.body];
  body.splice(body.length - review.availability.choices.length, 0, section);
  return { ...view, body };
}

export function recipientOmissionReviewByRevisionView(
  review: RecipientImportRowStatusReview,
): PickerView {
  return withRevisionReview(recipientImportRowStatusView(review), review);
}

/** Preserve the original choice checks and show changed pins before accepting a new choice. */
export function recheckRecipientOmissionReviewByRevision(
  values: ActionValues,
  shown: RecipientImportRowStatusReview,
  preview: ImportPreviewResult,
  freshFacts: RecipientFacts,
): RecipientImportRowStatusRecheckResult {
  const result = recheckRecipientImportRowStatusAction(
    values,
    shown,
    preview,
    freshFacts,
  );
  if (result.status === "continue") return result;

  const review = "review" in result ? result.review : shown;
  return { ...result, view: withRevisionReview(result.view, review) };
}

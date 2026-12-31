import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import {
  recipientChoiceView,
  type RecipientChoiceScreenOptions,
} from "./recipient-choice-screen.ts";
import { groupRecipientUnavailableReasons } from "./recipient-grouped-reasons.ts";
import type {
  RecipientImportRowStatusReview,
  RecipientImportSkillRow,
} from "./recipient-import-row-status.ts";
import type { RepoAccessReason } from "./recipient-repo-path-review.ts";

type Folder = Pick<RecipientImportSkillRow, "itemIndex" | "name" | "path">;
type Revision = {
  readonly commit: string;
  readonly folders: readonly Folder[];
};
type Repository = {
  readonly repo: string;
  readonly revisions: readonly Revision[];
};

export type RecipientOmittedRevisionGroup = {
  readonly reason: RepoAccessReason;
  readonly repositories: readonly Repository[];
};

/**
 * Keep the existing reason and repository order. Only the import rows retain
 * the original belt indices after availability separates out the remainder.
 */
export function groupRecipientOmittedRevisions(
  review: RecipientImportRowStatusReview,
): RecipientOmittedRevisionGroup[] {
  const groups = groupRecipientUnavailableReasons(
    review.choiceReview.availability,
  );
  const omitted = review.rows.filter(
    (row): row is RecipientImportSkillRow =>
      row.kind === "skill" && row.status === "unavailable",
  );
  const result: RecipientOmittedRevisionGroup[] = [];
  for (const group of groups.unavailable) {
    if (group.kind !== "repository") continue;
    const { reason } = group;
    if (reason !== "repo-no-access" && reason !== "repo-not-checked") continue;

    const repositories = group.repositories.map(({ repo }) => {
      const pins = new Map<string, Folder[]>();
      for (const row of omitted) {
        if (row.repo !== repo || row.reason !== reason) continue;
        const { commit, itemIndex, name, path } = row;
        const folders = pins.get(commit) ?? [];
        folders.push({ itemIndex, name, path });
        pins.set(commit, folders);
      }
      return {
        repo,
        revisions: Array.from(pins, ([commit, folders]) => ({
          commit,
          folders,
        })),
      };
    });
    result.push({ reason, repositories });
  }
  return result;
}

function renderRevision({ commit, folders }: Revision): ViewNode {
  return el(
    "section",
    {},
    el("h5", {}, "Commit ", el("code", {}, commit)),
    el(
      "ul",
      {},
      ...folders.map(({ itemIndex, name, path }) =>
        el(
          "li",
          {},
          `Item ${itemIndex + 1} — `,
          el("strong", {}, name),
          " in ",
          el("code", {}, path),
        ),
      ),
    ),
  );
}

function renderGroup(group: RecipientOmittedRevisionGroup): ViewNode {
  const label =
    group.reason === "repo-no-access"
      ? "Repository access unavailable"
      : "Repository access unknown (could not be checked)";
  return el(
    "section",
    {},
    el("h3", {}, label),
    ...group.repositories.map(({ repo, revisions }) =>
      el("section", {}, el("h4", {}, repo), ...revisions.map(renderRevision)),
    ),
  );
}

/** Add read-only pin details before the current review's own choice forms. */
export function recipientOmittedRevisionsView(
  review: RecipientImportRowStatusReview,
  options?: RecipientChoiceScreenOptions,
): PickerView {
  const base = recipientChoiceView(review.choiceReview, options);
  const groups = groupRecipientOmittedRevisions(review);
  if (groups.length === 0) return base;

  const body = [...base.body];
  const firstChoice =
    body.length - review.choiceReview.availability.choices.length;
  body.splice(
    firstChoice,
    0,
    el(
      "section",
      {},
      el("h2", {}, "Omitted skill revisions"),
      ...groups.map(renderGroup),
    ),
  );
  return { ...base, body };
}

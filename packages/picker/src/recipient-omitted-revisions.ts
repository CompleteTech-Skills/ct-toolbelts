import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import {
  recipientChoiceView,
  type RecipientChoiceScreenOptions,
} from "./recipient-choice-screen.ts";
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
 * Use the import rows for both grouping and display. They carry cleaned
 * repository names and the original belt indices in belt order.
 */
export function groupRecipientOmittedRevisions(
  review: RecipientImportRowStatusReview,
): RecipientOmittedRevisionGroup[] {
  const result: RecipientOmittedRevisionGroup[] = [];
  for (const reason of ["repo-no-access", "repo-not-checked"] as const) {
    const byRepo = new Map<string, Map<string, Folder[]>>();
    for (const row of review.rows) {
      if (
        row.kind !== "skill" ||
        row.status !== "unavailable" ||
        row.reason !== reason
      ) {
        continue;
      }

      const { repo, commit, itemIndex, name, path } = row;
      const pins = byRepo.get(repo) ?? new Map<string, Folder[]>();
      const folders = pins.get(commit) ?? [];
      folders.push({ itemIndex, name, path });
      pins.set(commit, folders);
      byRepo.set(repo, pins);
    }
    if (byRepo.size === 0) continue;

    const repositories = Array.from(byRepo, ([repo, pins]) => ({
      repo,
      revisions: Array.from(pins, ([commit, folders]) => ({ commit, folders })),
    }));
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

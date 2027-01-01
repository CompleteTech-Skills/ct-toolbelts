/** Read-only hints for skill paths that changed between local import previews. */
import type { ImportResult } from "../../core/src/import-preview.ts";
import {
  importReviewView,
  readImportReviewAction,
  type ImportReviewActionResult,
  type ImportReviewScreenOptions,
} from "./import-review-screen.ts";
import {
  compareImportPreviews,
  importRevisionDiffSection,
  type ImportRevisionComparison,
  type SkillMemberAdded,
  type SkillMemberRemoved,
} from "./import-revision-review-diff.ts";
import {
  el,
  type ActionValues,
  type PickerView,
  type ViewElement,
} from "./picker-view.ts";

export type PossibleFolderMove = {
  readonly repo: string;
  readonly name: string;
  readonly commit: string;
  readonly previousPath: string;
  readonly currentPath: string;
};

/** Count only removed and added skills. A shared pin never replaces either identity. */
export function compareImportReviewFolderMoves(
  previous: ImportResult,
  current: ImportResult,
): {
  readonly comparison: ImportRevisionComparison;
  readonly possibleMoves: readonly PossibleFolderMove[];
} {
  const comparison = compareImportPreviews(previous, current);
  const possibleMoves: PossibleFolderMove[] = [];
  if (comparison.status !== "compared") return { comparison, possibleMoves };

  const groups = new Map<
    string,
    {
      removed: SkillMemberRemoved[];
      added: SkillMemberAdded[];
    }
  >();
  for (const side of ["removed", "added"] as const) {
    for (const row of comparison[side]) {
      if (row.kind !== "skill") continue;
      const key = JSON.stringify([row.repo, row.name, row.commit]);
      let group = groups.get(key);
      if (!group) {
        group = { removed: [], added: [] };
        groups.set(key, group);
      }
      group[side].push(row);
    }
  }
  for (const { removed, added } of groups.values()) {
    if (removed.length !== 1 || added.length !== 1) continue;
    const { repo, name, commit, path: previousPath } = removed[0];
    possibleMoves.push({
      repo,
      name,
      commit,
      previousPath,
      currentPath: added[0].path,
    });
  }
  return { comparison, possibleMoves };
}

function folder(path: string): ViewElement {
  return el(
    "span",
    {},
    el("code", {}, path),
    path === "." ? " (repository root)" : "",
  );
}

function moveSection(moves: readonly PossibleFolderMove[]): ViewElement {
  return el(
    "section",
    { "aria-label": "Possible folder moves" },
    el("h3", {}, "Possible folder moves"),
    el(
      "p",
      {},
      "Each pair shares a repository, skill name and commit. Review the removed and added folders as separate skills.",
    ),
    el(
      "ul",
      {},
      ...moves.map((move) =>
        el(
          "li",
          {},
          el("strong", {}, "Possible move"),
          " for ",
          el("code", {}, move.name),
          " from ",
          folder(move.previousPath),
          " to ",
          folder(move.currentPath),
          " in ",
          el("code", {}, move.repo),
          " at commit ",
          el("code", {}, move.commit),
          ".",
        ),
      ),
    ),
  );
}

function withComparison(
  view: PickerView,
  previous: ImportResult,
  current: ImportResult,
): PickerView {
  const { comparison, possibleMoves } = compareImportReviewFolderMoves(
    previous,
    current,
  );
  const sections = [importRevisionDiffSection(comparison)];
  const announcements = [view.announcement];
  if (comparison.status !== "compared") {
    announcements.push("Revision comparison unavailable.");
  } else {
    announcements.push(
      comparison.hasChanges
        ? "Revision changes detected."
        : "No revision changes detected.",
    );
  }
  const count = possibleMoves.length;
  if (count > 0) {
    sections.push(moveSection(possibleMoves));
    announcements.push(
      `${count} possible folder ${count === 1 ? "move" : "moves"}.`,
    );
  }
  return {
    ...view,
    body: [...sections, ...view.body],
    announcement: announcements.filter(Boolean).join(" "),
  };
}

export function importReviewFolderMovesView(
  previous: ImportResult,
  current: ImportResult,
  options?: ImportReviewScreenOptions,
): PickerView {
  return withComparison(importReviewView(current, options), previous, current);
}

export function readImportReviewFolderMovesAction(
  values: ActionValues,
  previous: ImportResult,
  current: ImportResult,
  options?: ImportReviewScreenOptions,
): ImportReviewActionResult {
  const result = readImportReviewAction(values, current, options);
  if (result.status === "continue") return result;
  return { ...result, view: withComparison(result.view, previous, current) };
}

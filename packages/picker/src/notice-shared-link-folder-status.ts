/** Combine one-link-per-range review notices with per-folder cached evidence. */

import {
  buildDistinctComparisonTargets,
  distinctComparisonTargetsView,
  type DistinctComparisonTargetsOptions,
  type DistinctComparisonTargetsResult,
  type NoticeReviewRow,
} from "./notice-distinct-comparison-targets.ts";
import {
  buildNoticeFolderChangeEvidence,
  type CompareCachedSkillFolderRevisionsFn,
  type NoticeFolderChangeEvidence,
} from "./notice-folder-change-evidence.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import type { NoticeReviewBinding } from "./notice-review-binding.ts";

export type NoticeSharedLinkFolderStatusInput = {
  readonly rows: readonly NoticeReviewRow[] | null | undefined;
  readonly binding: NoticeReviewBinding | null | undefined;
  readonly cacheRoot: string;
  readonly compareRevisions?: CompareCachedSkillFolderRevisionsFn;
  readonly viewOptions?: DistinctComparisonTargetsOptions;
};

export type NoticeSharedLinkFolderStatusResult = {
  readonly comparisons: DistinctComparisonTargetsResult;
  readonly folderEvidence: readonly {
    readonly id: string;
    readonly evidence: NoticeFolderChangeEvidence;
  }[];
  readonly view: PickerView;
};

/**
 * Add one cached folder observation for each skill notice while preserving the
 * grouped comparison links and each notice's own range and warning. Tools do
 * not participate in folder comparisons, even when their names match skills.
 */
export async function buildNoticeSharedLinkFolderStatus(
  input: NoticeSharedLinkFolderStatusInput,
): Promise<NoticeSharedLinkFolderStatusResult> {
  const comparisons = buildDistinctComparisonTargets(input.rows, input.binding);
  const folderEvidence = await Promise.all(
    comparisons.notices
      .filter(
        (item) =>
          item.kind === "skill" &&
          item.notice !== null &&
          item.repository !== null &&
          item.folder !== null &&
          item.previousVersion !== null,
      )
      .map(async (item) => ({
        id: item.id,
        evidence: await buildNoticeFolderChangeEvidence({
          notice: item.notice!,
          repository: item.repository!,
          folder: item.folder!,
          cacheRoot: input.cacheRoot,
          compareRevisions: input.compareRevisions,
        }),
      })),
  );

  const baseView = distinctComparisonTargetsView(
    input.rows,
    input.binding,
    input.viewOptions,
  );
  const evidenceItems: ViewNode[] = folderEvidence.map(({ evidence }) =>
    el(
      "li",
      {},
      el("h3", {}, `skill: ${evidence.name} (${evidence.folder})`),
      el("p", {}, evidence.warningText),
      el("p", {}, `Folder evidence: ${evidence.status}.`),
      el("p", {}, evidence.summaryText),
    ),
  );
  const view: PickerView = {
    ...baseView,
    body: [
      ...baseView.body,
      ...(evidenceItems.length === 0
        ? []
        : [
            el(
              "section",
              {},
              el("h2", {}, "Folder change evidence"),
              el("ul", {}, ...evidenceItems),
            ),
          ]),
    ],
  };

  return Object.freeze({
    comparisons,
    folderEvidence: Object.freeze(folderEvidence),
    view,
  });
}

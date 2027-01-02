import type { ContextKey } from "../../core/src/context-size-setting.ts";
import {
  contextEditorLateReportReview,
  type ContextEditorLateReportReviewInput,
} from "./context-editor-late-report-review.ts";
import { contextAnswerWindowConfusion } from "./context-answer-window-confusion.ts";
import { el, type PickerView } from "./picker-view.ts";

export type ContextDraftFreeSpaceReviewInput =
  ContextEditorLateReportReviewInput & {
    /** Identity attached to the reading; stale readings from another model are ignored. */
    readonly reportKey: ContextKey;
  };

/**
 * Combines the late-report editor review with a read-only comparison between
 * the preserved draft total window and a matching model's reported free space.
 */
export function contextDraftFreeSpaceReview(
  input: ContextDraftFreeSpaceReviewInput,
): PickerView {
  const review = contextEditorLateReportReview(input);
  const comparison = contextAnswerWindowConfusion({
    key: input.state.key,
    reportKey: input.reportKey,
    reportedFreeSpace: input.state.report.freeSpace,
    draft: { tokens: [input.draft] },
  });

  if (comparison === null) return review;

  return {
    ...review,
    body: [
      ...review.body,
      el(
        "section",
        { "aria-label": "Draft and reported free-space comparison" },
        ...comparison.body,
      ),
    ],
  };
}

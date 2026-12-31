import type { NoticeCacheReopen } from "../../core/src/notice-cache-reopen.ts";
import {
  libraryNoticeOverview,
  readLibraryNoticeOverviewAction,
  type LibraryBeltEntry,
  type LibraryNoticeOverviewInput,
  type LibraryNoticeScreen,
  type NoticeSnapshot,
} from "./library-notice-overview.ts";
import type { ActionValues } from "./picker-view.ts";

export type WithdrawalReviewPageInput = {
  entries: readonly LibraryBeltEntry[];
  cache: NoticeCacheReopen;
  now: Date;
  maxAgeMs: number;
};

/** Recheck the supplied offline cache for every library copy on each response. */
export async function withdrawalReviewPage(
  input: WithdrawalReviewPageInput,
  values: ActionValues = {},
): Promise<LibraryNoticeScreen> {
  if (!(input.now instanceof Date) || !Number.isFinite(input.now.getTime())) {
    throw new TypeError("now must be a valid Date");
  }
  const results = await Promise.all(
    input.entries.map((entry) =>
      input.cache.check({ belt: entry.beltName, version: entry.version }),
    ),
  );
  const saved = results.find((result) => result.saved !== null)?.saved ?? null;
  const overviewInput: LibraryNoticeOverviewInput = {
    entries: input.entries,
    saved: saved as NoticeSnapshot | null,
    now: input.now,
    maxAgeMs: input.maxAgeMs,
  };
  return readLibraryNoticeOverviewAction(values, overviewInput);
}

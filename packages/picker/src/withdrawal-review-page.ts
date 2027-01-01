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

/** Recheck the supplied offline cache once per unique belt and version pair on each response. */
export async function withdrawalReviewPage(
  input: WithdrawalReviewPageInput,
  values: ActionValues = {},
): Promise<LibraryNoticeScreen> {
  if (!(input.now instanceof Date) || !Number.isFinite(input.now.getTime())) {
    throw new TypeError("now must be a valid Date");
  }
  const uniquePairs = new Map<string, { belt: string; version: string }>();
  for (const entry of input.entries) {
    const key = JSON.stringify([entry.beltName, entry.version]);
    if (!uniquePairs.has(key)) {
      uniquePairs.set(key, { belt: entry.beltName, version: entry.version });
    }
  }
  const results = await Promise.all(
    [...uniquePairs.values()].map((pair) => input.cache.check(pair)),
  );
  const saved = results.reduce<NoticeSnapshot | null>((latest, result) => {
    const candidate = result.saved;
    if (candidate === null) return latest;
    if (
      latest === null ||
      Date.parse(candidate.checkedAt) > Date.parse(latest.checkedAt)
    ) {
      return candidate;
    }
    return latest;
  }, null);
  const newestCheckedAt = results.reduce((latest, result) => {
    if (!result.refreshed || result.saved === null) return latest;
    return Math.max(latest, Date.parse(result.saved.checkedAt));
  }, Number.NEGATIVE_INFINITY);
  const evaluatedAt = Math.max(input.now.getTime(), newestCheckedAt);
  const overviewInput: LibraryNoticeOverviewInput = {
    entries: input.entries,
    saved,
    now: new Date(evaluatedAt),
    maxAgeMs: input.maxAgeMs,
  };
  return readLibraryNoticeOverviewAction(values, overviewInput);
}

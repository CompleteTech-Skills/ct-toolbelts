import type { NoticeCacheReopen } from "../../core/src/notice-cache-reopen.ts";
import {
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
  const { cache, now, maxAgeMs } = input;
  const startedAt = now instanceof Date ? now.getTime() : Number.NaN;
  if (!Number.isFinite(startedAt)) {
    throw new TypeError("now must be a valid Date");
  }

  // The caller can reuse the library and form values while checks are pending.
  const entries = structuredClone(input.entries);
  const action = structuredClone(values);
  const uniquePairs = new Map<string, { belt: string; version: string }>();
  for (const entry of entries) {
    const key = JSON.stringify([entry.beltName, entry.version]);
    if (!uniquePairs.has(key)) {
      uniquePairs.set(key, { belt: entry.beltName, version: entry.version });
    }
  }
  const results = await Promise.all(
    [...uniquePairs.values()].map((pair) => cache.check(pair)),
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
  const evaluatedAt = Math.max(startedAt, newestCheckedAt);
  const overviewInput: LibraryNoticeOverviewInput = {
    entries,
    saved,
    now: new Date(evaluatedAt),
    maxAgeMs,
  };
  return readLibraryNoticeOverviewAction(action, overviewInput);
}

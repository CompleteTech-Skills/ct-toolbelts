import type { UpdateNotice } from "../../core/src/update-notice.ts";

export type NoticeReviewVersionMatch = {
  readonly notice: UpdateNotice;
  readonly changesUrl: string | null;
};

export type NoticeReviewVersionInventory = {
  /** The complete review, in its original order. */
  readonly review: readonly UpdateNotice[];
  /** Notices whose previous version exactly equals the requested version. */
  readonly previousMatches: readonly NoticeReviewVersionMatch[];
  /** Notices whose current version exactly equals the requested version. */
  readonly currentMatches: readonly NoticeReviewVersionMatch[];
};

/** Find exact version matches on either side of each reviewed update. */
export function buildNoticeReviewVersionInventory(
  review: readonly UpdateNotice[],
  version: string,
): NoticeReviewVersionInventory {
  const previousMatches: NoticeReviewVersionMatch[] = [];
  const currentMatches: NoticeReviewVersionMatch[] = [];

  for (const notice of review) {
    if (notice.previousVersion === version) {
      previousMatches.push({ notice, changesUrl: notice.changesUrl });
    }
    if (notice.currentVersion === version) {
      currentMatches.push({ notice, changesUrl: notice.changesUrl });
    }
  }

  return { review, previousMatches, currentMatches };
}

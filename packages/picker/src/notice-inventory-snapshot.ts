import type { UpdateNotice } from "../../core/src/update-notice.ts";
import {
  buildNoticeReviewVersionInventory,
  type NoticeReviewVersionInventory,
  type NoticeReviewVersionMatch,
} from "./notice-review-version-inventory.ts";

function snapshotNotice(notice: UpdateNotice): UpdateNotice {
  return Object.freeze({
    kind: notice.kind,
    name: notice.name,
    server: notice.server,
    previousVersion: notice.previousVersion,
    currentVersion: notice.currentVersion,
    changesUrl: notice.changesUrl,
    changedFields: Object.freeze([...notice.changedFields]),
    text: notice.text,
  });
}

function freezeMatches(
  matches: readonly NoticeReviewVersionMatch[],
): readonly NoticeReviewVersionMatch[] {
  return Object.freeze(
    matches.map((match) =>
      Object.freeze({
        notice: match.notice,
        changesUrl: match.changesUrl,
      }),
    ),
  );
}

/**
 * Capture a coherent, frozen review snapshot before running exact version lookup.
 *
 * The original buildNoticeReviewVersionInventory keeps its reference contract;
 * this opt-in wrapper ensures returned notices, changed field lists, match sets,
 * and comparison links stay consistent after the caller refreshes or mutates
 * its review list.
 */
export function buildNoticeReviewVersionInventorySnapshot(
  review: readonly UpdateNotice[],
  version: string,
): NoticeReviewVersionInventory {
  const reviewSnapshot = Object.freeze(review.map(snapshotNotice));
  const inventory = buildNoticeReviewVersionInventory(reviewSnapshot, version);

  return Object.freeze({
    review: inventory.review,
    previousMatches: freezeMatches(inventory.previousMatches),
    currentMatches: freezeMatches(inventory.currentMatches),
  });
}

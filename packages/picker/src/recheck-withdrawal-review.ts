/** Recheck a notice review against caller supplied fresh local notice facts. */

import type { BeltNotice } from "../../core/src/belt-notices.ts";
import type { ActionValues } from "./picker-view.ts";
import {
  readWithdrawalReviewAction,
  withdrawalReviewScreen,
  type WithdrawalReviewInput,
  type WithdrawalReviewScreen,
} from "./withdrawal-review-screen.ts";

const REVIEW_NOTICE_ACTION = "review-notice";
const CANCEL_NOTICE_ACTION = "cancel-notice";

function singleValue(values: ActionValues, key: string): string | null {
  const entry = values[key];
  return Array.isArray(entry) && entry.length === 1 ? entry[0] : null;
}

function validRequest(values: ActionValues, requestId: string): boolean {
  return singleValue(values, "request") === requestId;
}

function sameNotice(
  left: BeltNotice | null,
  right: BeltNotice | null,
): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.belt === right.belt &&
    left.version === right.version &&
    left.state === right.state &&
    left.reason === right.reason &&
    left.at === right.at
  );
}

function samePresentedReview(
  presented: WithdrawalReviewInput,
  fresh: WithdrawalReviewInput,
): boolean {
  return (
    presented.beltName === fresh.beltName &&
    presented.version === fresh.version &&
    presented.noticeCheck.needsPerson === fresh.noticeCheck.needsPerson &&
    sameNotice(presented.noticeCheck.notice, fresh.noticeCheck.notice)
  );
}

/**
 * Resolve a notice review continuation using a fresh check for the same
 * request. If the displayed notice or belt version changed, render the fresh
 * review and require a separate continuation. This acknowledges a notice only;
 * the ordinary belt load checks still decide whether loading is allowed.
 */
export function recheckWithdrawalReviewAction(
  values: ActionValues,
  presented: WithdrawalReviewInput,
  fresh: WithdrawalReviewInput,
): WithdrawalReviewScreen {
  const action = singleValue(values, "action");

  if (
    action === CANCEL_NOTICE_ACTION &&
    validRequest(values, presented.belt.requestId)
  ) {
    return readWithdrawalReviewAction(values, presented);
  }

  if (
    action !== REVIEW_NOTICE_ACTION ||
    !validRequest(values, presented.belt.requestId)
  ) {
    return readWithdrawalReviewAction(values, presented);
  }

  if (fresh.belt.requestId !== presented.belt.requestId) {
    return withdrawalReviewScreen(presented);
  }

  if (!samePresentedReview(presented, fresh)) {
    return withdrawalReviewScreen(fresh);
  }

  return readWithdrawalReviewAction(values, fresh);
}

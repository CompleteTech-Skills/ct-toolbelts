import {
  safeBeltNoticeText,
  type NoticeCheck,
} from "../../core/src/belt-notices.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type WithdrawalReasonChangeReviewInput = {
  belt: string;
  version: string;
  previousBelt: string;
  previousVersion: string;
  previous: NoticeCheck;
  current: NoticeCheck;
};

function stateName(check: NoticeCheck): string {
  if (check.notice === null) return check.status;
  return check.notice.state === "withdrawn" ? "withdrawn" : "on hold";
}

function checkedDate(check: NoticeCheck): string {
  return check.lastChecked === null
    ? "date unavailable"
    : safeBeltNoticeText(check.lastChecked);
}

function currentDetails(check: NoticeCheck): ViewNode[] {
  if (check.notice === null) {
    return [el("p", {}, safeBeltNoticeText(check.text))];
  }
  const state = stateName(check);
  return [
    el("p", {}, `Current notice: ${state}.`),
    el("p", {}, `Reason: ${safeBeltNoticeText(check.notice.reason)}`),
    el("p", {}, `Notice issued: ${safeBeltNoticeText(check.notice.at)}`),
    el(
      "p",
      {},
      `Applies to: ${check.notice.version === null ? "all versions" : `version ${safeBeltNoticeText(check.notice.version)}`}`,
    ),
    el("p", {}, safeBeltNoticeText(check.text)),
  ];
}

function comparisonMessage(
  previous: NoticeCheck,
  current: NoticeCheck,
  version: string,
): string {
  if (current.status === "unknown" && previous.notice !== null) {
    return "The current status is unknown. We cannot confirm that the earlier notice was lifted while offline.";
  }
  if (
    previous.notice === null &&
    current.notice !== null &&
    current.notice.version === version
  ) {
    return `New version-specific notice applies to ${safeBeltNoticeText(version)}.`;
  }
  if (previous.notice === null && current.notice !== null) {
    return current.notice.version === null
      ? "A new notice applies to all versions."
      : "A new notice was added to the saved results.";
  }
  if (previous.notice !== null && current.notice === null) {
    return "The current saved result has no matching notice. This comparison alone does not establish that the earlier notice was lifted.";
  }
  if (previous.notice !== null && current.notice !== null) {
    const beforeState = stateName(previous);
    const afterState = stateName(current);
    if (beforeState !== afterState) {
      return `State changed from ${beforeState} to ${afterState}.`;
    }
    if (previous.notice.reason !== current.notice.reason) {
      return "Reason changed; the notice state is unchanged.";
    }
  }
  if (
    ((previous.notice === null &&
      current.notice === null &&
      previous.status === current.status) ||
      (previous.notice !== null &&
        current.notice !== null &&
        previous.notice.state === current.notice.state &&
        previous.notice.reason === current.notice.reason)) &&
    (previous.stale !== current.stale ||
      previous.lastChecked !== current.lastChecked)
  ) {
    return "Freshness changed; the notice content and state are unchanged.";
  }
  if (current.status === "unknown") {
    return "The current status is unknown; no change to the earlier notice can be confirmed.";
  }
  return "No notice change was found in these saved results.";
}

/** Show the refreshed belt notice and a dated, read-only comparison with the prior saved result. */
export function withdrawalReasonChangeReview(
  input: WithdrawalReasonChangeReviewInput,
): PickerView {
  const belt = safeBeltNoticeText(input.belt);
  const version = safeBeltNoticeText(input.version);
  const sameSelection =
    input.previousBelt === input.belt &&
    input.previousVersion === input.version;
  const message = sameSelection
    ? comparisonMessage(input.previous, input.current, input.version)
    : "A different belt selection was made, so these notice results were not compared.";
  const body: ViewNode[] = [
    el(
      "section",
      { "aria-label": "Current public belt notice" },
      el("h2", {}, `Current notice status for ${belt} (${version})`),
      ...currentDetails(input.current),
    ),
    el("p", {}, message),
  ];

  if (sameSelection && input.previous.notice !== null) {
    body.push(
      el(
        "section",
        { "aria-label": "Earlier saved belt notice" },
        el("h3", {}, "Earlier saved result (historical)"),
        el(
          "p",
          {},
          `Checked: ${checkedDate(input.previous)}${input.previous.stale ? " (saved result is out of date)" : ""}. ${stateName(input.previous)} notice: ${safeBeltNoticeText(input.previous.notice.reason)}`,
        ),
        el(
          "p",
          {},
          "This earlier result is shown for context and is not the current notice.",
        ),
      ),
    );
  }

  return {
    title: `Notice update for ${belt}`,
    body,
    announcement: `${message} Current status: ${safeBeltNoticeText(input.current.text)}`,
  };
}

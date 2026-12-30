import {
  safeBeltNoticeText,
  type NoticeCheck,
} from "../../core/src/belt-notices.ts";
import { beltView, type BeltViewInput } from "./belt-view.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export type WithdrawalReviewInput = {
  belt: BeltViewInput;
  beltName: string;
  version: string;
  noticeCheck: NoticeCheck;
  showActions?: boolean;
};

export type WithdrawalReviewScreen = {
  stage: "notice-review" | "belt" | "cancelled";
  view: PickerView;
  body: readonly ViewNode[];
};

const REVIEW_NOTICE_ACTION = "review-notice";
const CANCEL_NOTICE_ACTION = "cancel-notice";

function validRequest(values: ActionValues, requestId: string): boolean {
  return (
    Array.isArray(values.request) &&
    values.request.length === 1 &&
    values.request[0] === requestId
  );
}

function beltScreen(input: WithdrawalReviewInput): WithdrawalReviewScreen {
  const view = beltView(input.belt);
  const noticeText = safeBeltNoticeText(input.noticeCheck.text);
  const body = [
    el(
      "section",
      { "aria-label": "Public belt notice" },
      el("p", {}, noticeText),
      ...(input.noticeCheck.lastChecked === null
        ? [el("p", {}, "No saved check is available.")]
        : [
            el(
              "p",
              {},
              `Last checked: ${safeBeltNoticeText(input.noticeCheck.lastChecked)}`,
            ),
          ]),
      el(
        "p",
        {},
        "Reviewing this notice does not approve loading. The belt's ordinary load checks still apply.",
      ),
    ),
    ...view.body,
  ];
  return {
    stage: "belt",
    view: {
      ...view,
      body,
      announcement: `${noticeText} ${view.announcement ?? ""}`.trim(),
    },
    body,
  };
}

/** Show a person-review gate for a known withdrawal or hold before the belt form. */
export function withdrawalReviewScreen(
  input: WithdrawalReviewInput,
): WithdrawalReviewScreen {
  if (!input.noticeCheck.needsPerson) return beltScreen(input);

  const notice = input.noticeCheck.notice;
  const state = notice?.state === "withdrawn" ? "withdrawn" : "on hold";
  const beltName = safeBeltNoticeText(input.beltName);
  const version = safeBeltNoticeText(input.version);
  const reason = safeBeltNoticeText(notice?.reason ?? input.noticeCheck.text);
  const details: ViewNode[] = [
    el("h2", {}, `${beltName} (${version}) is ${state}`),
    el("p", {}, el("strong", {}, `Reason: ${reason}`)),
  ];
  if (notice !== null) {
    details.push(
      el("p", {}, `Notice issued: ${safeBeltNoticeText(notice.at)}`),
    );
  }
  details.push(
    el(
      "p",
      {},
      input.noticeCheck.lastChecked === null
        ? "No saved check is available."
        : `Last checked: ${safeBeltNoticeText(input.noticeCheck.lastChecked)}${input.noticeCheck.stale ? " (saved result is stale)" : ""}`,
    ),
    el(
      "p",
      {},
      "A person must review this warning before the belt form is available.",
    ),
  );
  if (input.showActions !== false) {
    details.push(
      actionForm(
        REVIEW_NOTICE_ACTION,
        { request: input.belt.requestId },
        el("button", { type: "submit" }, "Review notice and continue"),
      ),
      actionForm(
        CANCEL_NOTICE_ACTION,
        { request: input.belt.requestId },
        el("button", { type: "submit" }, "Cancel"),
      ),
    );
  }
  const body = [
    el("section", { "aria-label": "Belt notice requires review" }, ...details),
  ];
  const view = {
    title: `Review notice for ${beltName}`,
    body,
    announcement: `${beltName} is ${state}. ${reason} A person must review this warning.`,
  };
  return { stage: "notice-review", view, body };
}

/** Resolve the explicit notice review or cancel action; this never approves a load. */
export function readWithdrawalReviewAction(
  values: ActionValues,
  input: WithdrawalReviewInput,
): WithdrawalReviewScreen {
  if (!input.noticeCheck.needsPerson) return beltScreen(input);
  const action =
    Array.isArray(values.action) && values.action.length === 1
      ? values.action[0]
      : null;
  if (
    validRequest(values, input.belt.requestId) &&
    action === REVIEW_NOTICE_ACTION
  ) {
    return beltScreen(input);
  }
  if (
    validRequest(values, input.belt.requestId) &&
    action === CANCEL_NOTICE_ACTION
  ) {
    const view = {
      title: "Belt review cancelled",
      body: [el("p", {}, "Cancelled. The belt was not loaded.")],
      announcement: "Belt review cancelled. The belt was not loaded.",
    };
    return { stage: "cancelled", view, body: view.body };
  }
  return withdrawalReviewScreen(input);
}

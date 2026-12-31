import { safeBeltNoticeText } from "../../../core/src/belt-notices.ts";
import type { WithdrawalReviewInput } from "../../../picker/src/withdrawal-review-screen.ts";
import {
  createScreen,
  type ScreenAction,
  type ScreenEvent,
  type ScreenRow,
  type ScreenView,
} from "./screen.ts";

export type PiWithdrawalNoticeIntent =
  { type: "continue" } | { type: "cancel" } | { type: "close" };

type PiWithdrawalNoticeStage = "notice-review" | "belt-review" | "cancelled";

export type PiWithdrawalNoticeScreen = {
  render(width: number): string[];
  handleInput(data: string): void;
  refresh(input: WithdrawalReviewInput): void;
  stage(): PiWithdrawalNoticeStage;
};

const CONTINUE_ACTION = "continue-notice-review";
const CANCEL_ACTION = "cancel-notice-review";

function safe(value: string): string {
  return safeBeltNoticeText(value).trim();
}

function beltReviewView(input: WithdrawalReviewInput): ScreenView {
  const { belt } = input;
  const notices = [
    input.noticeCheck.text,
    input.noticeCheck.lastChecked === null
      ? "No saved notice check is available."
      : `Last checked: ${safe(input.noticeCheck.lastChecked)}${input.noticeCheck.stale ? " (saved result is stale)" : ""}`,
    ...(belt.description ? [safe(belt.description)] : []),
    "Reviewing this notice does not approve loading. The belt's ordinary load checks still apply.",
    `${belt.warning.symbol} ${safe(belt.warning.label)}: ${safe(belt.warning.score)}`,
  ];
  if (belt.warning.message !== null) notices.push(safe(belt.warning.message));
  if (belt.warning.note !== null) notices.push(safe(belt.warning.note));
  const rows: ScreenRow[] = belt.items.map((item) => ({
    id: item.id,
    text: `${item.kind}: ${safe(item.name)}`,
    detail: [
      item.description ? safe(item.description) : "",
      item.provider ? safe(item.provider) : "Provider not known",
      `Trust: ${safe(item.trust)}`,
      item.tokens === null
        ? "Size not known"
        : `about ${item.tokens} tokens (estimate)`,
      item.unavailable ? `Unavailable: ${safe(item.unavailable)}` : "",
    ]
      .filter(Boolean)
      .join(" | "),
    selected: item.unavailable === undefined,
  }));
  return {
    title: safe(belt.name),
    query: "",
    notices,
    rows,
    actions: [],
  };
}

function noticeView(input: WithdrawalReviewInput): ScreenView {
  const notice = input.noticeCheck.notice;
  const state = notice?.state === "withdrawn" ? "withdrawn" : "on hold";
  const notices = [
    `${safe(input.beltName)} (${safe(input.version)}) is ${state}`,
    `Reason: ${safe(notice?.reason ?? input.noticeCheck.text)}`,
  ];
  if (notice !== null) notices.push(`Notice issued: ${safe(notice.at)}`);
  notices.push(
    input.noticeCheck.lastChecked === null
      ? "No saved check is available."
      : `Last checked: ${safe(input.noticeCheck.lastChecked)}${input.noticeCheck.stale ? " (saved result is stale)" : ""}`,
    "Reviewing this notice does not approve loading.",
  );
  const actions: ScreenAction[] = [
    {
      id: CONTINUE_ACTION,
      label: "Continue to belt review",
      enabled: true,
      confirm: false,
    },
    { id: CANCEL_ACTION, label: "Cancel", enabled: true, confirm: false },
  ];
  return {
    title: "Belt withdrawal notice",
    query: "",
    notices,
    rows: [],
    actions,
  };
}

export function createPiWithdrawalNoticeScreen(
  initial: WithdrawalReviewInput,
  emit: (intent: PiWithdrawalNoticeIntent) => void,
): PiWithdrawalNoticeScreen {
  let current = initial;
  let stage: PiWithdrawalNoticeStage = initial.noticeCheck.needsPerson
    ? "notice-review"
    : "belt-review";
  const screen = createScreen(
    stage === "notice-review" ? noticeView(current) : beltReviewView(current),
    (event: ScreenEvent) => {
      if (event.type === "close") {
        emit({ type: "close" });
        return;
      }
      if (event.type !== "action" || stage !== "notice-review") return;
      if (event.actionId === CONTINUE_ACTION) {
        stage = "belt-review";
        screen.update(beltReviewView(current));
        emit({ type: "continue" });
      } else if (event.actionId === CANCEL_ACTION) {
        stage = "cancelled";
        screen.update({
          title: "Belt review cancelled",
          query: "",
          notices: ["The belt was not loaded."],
          rows: [],
          actions: [],
        });
        emit({ type: "cancel" });
      }
    },
  );

  return {
    render(width) {
      return screen.render(width);
    },
    handleInput(data) {
      screen.handleInput(data);
    },
    refresh(next) {
      current = next;
      stage = next.noticeCheck.needsPerson ? "notice-review" : "belt-review";
      screen.update(
        stage === "notice-review" ? noticeView(next) : beltReviewView(next),
      );
    },
    stage() {
      return stage;
    },
  };
}

import {
  CONFIRM_LOAD_WARNING_ACTION,
  RETURN_TO_SELECTION_ACTION,
  createWarningConfirmationReview,
  readWarningConfirmationResponse,
  type WarningReviewInput,
  type WarningReviewResult,
} from "../../../picker/src/warning-confirmation-review.ts";
import { createScreen, type ScreenEvent, type ScreenView } from "./screen.ts";

export type WarningKeyboardReview = {
  render(width: number): string[];
  handleInput(data: string): void;
  update(input: WarningReviewInput): void;
  response(): WarningReviewResult | null;
  closed(): boolean;
};

function snapshotInput(input: WarningReviewInput): WarningReviewInput {
  return {
    proposal: {
      proposalId: input.proposal.proposalId,
      items: input.proposal.items.map((item) => ({ ...item })),
    },
    score: { ...input.score },
    options: { ...input.options },
  };
}

function itemLabel(
  item: WarningReviewInput["proposal"]["items"][number],
): string {
  const kind = item.kind === "skill" ? "Skill" : "Tool";
  const name = item.name?.trim() ? item.name : item.id;
  const version = item.version?.trim() ? ` ${item.version}` : "";
  const id = item.name?.trim() ? ` (${item.id})` : "";
  return `${kind}: ${name}${version}${id}`;
}

function toScreenView(input: WarningReviewInput): ScreenView {
  const review = createWarningConfirmationReview(input);
  const warning = review.warning;
  const notices = [
    `Score: ${warning.score}`,
    `Level: ${warning.symbol} ${warning.label}`,
  ];
  if (warning.message !== null) notices.push(warning.message);
  if (warning.note !== null) notices.push(warning.note);

  const actions = [];
  if (warning.confirm === "click") {
    actions.push({
      id: CONFIRM_LOAD_WARNING_ACTION,
      label: "Confirm proposed load",
      enabled: true,
      confirm: true,
    });
  } else if (warning.confirm === "waiting") {
    notices.push(
      "Waiting for a person to be present. No confirmation is available.",
    );
  }
  if (warning.confirm !== "waiting") {
    actions.push({
      id: RETURN_TO_SELECTION_ACTION,
      label: "Return to item selection",
      enabled: true,
      confirm: false,
    });
  }

  return {
    title: "Load score review",
    query: "",
    notices,
    rows: review.items.map((item, index) => ({
      id: `proposed:${index}:${item.id}`,
      text: itemLabel(item),
      selected: true,
    })),
    actions,
  };
}

export function createWarningKeyboardReview(
  initialInput: WarningReviewInput,
): WarningKeyboardReview {
  let currentInput = snapshotInput(initialInput);
  let latestResponse: WarningReviewResult | null = null;
  let wasClosed = false;

  function onEvent(event: ScreenEvent): void {
    if (event.type === "close") {
      wasClosed = true;
      return;
    }
    if (event.type !== "action") return;
    const review = createWarningConfirmationReview(currentInput);
    const values = {
      action: [event.actionId],
      proposalId: [review.proposalId],
      proposalToken: [review.proposalToken],
    };
    latestResponse = readWarningConfirmationResponse(values, currentInput);
  }

  const screen = createScreen(toScreenView(currentInput), onEvent);
  return {
    render: (width) => screen.render(width),
    handleInput: (data) => screen.handleInput(data),
    update(input) {
      currentInput = snapshotInput(input);
      latestResponse = null;
      wasClosed = false;
      screen.update(toScreenView(currentInput));
    },
    response: () => latestResponse,
    closed: () => wasClosed,
  };
}

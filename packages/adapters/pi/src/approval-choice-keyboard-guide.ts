import {
  approvalChoices,
  readApprovalChoice,
} from "../../../picker/src/approval-choices.ts";
import type {
  ApprovalScope,
  ApprovalSetting,
} from "../../../core/src/approval-decisions.ts";
import {
  createScreen,
  type ScreenAction,
  type ScreenEvent,
  type ScreenRow,
  type ScreenView,
} from "./screen.ts";

export type PiApprovalChoiceKeyboardOutcome =
  | { type: "preference"; scope: ApprovalScope; setting: ApprovalSetting }
  | { type: "close" };

export type PiApprovalChoiceKeyboardGuide = {
  render(width: number): string[];
  handleInput(data: string): void;
  view(): ScreenView;
};

const SCOPE_ORDER: readonly ApprovalScope[] = [
  "belt",
  "skill",
  "provider",
  "source",
  "organization",
];

const ACTIONS: readonly ScreenAction[] = [
  {
    id: "choose",
    label: "Use highlighted setting",
    enabled: true,
    confirm: false,
  },
  { id: "next-scope", label: "Next scope", enabled: true, confirm: false },
  {
    id: "previous-scope",
    label: "Previous scope",
    enabled: true,
    confirm: false,
  },
  {
    id: "cancel",
    label: "Back without a preference",
    enabled: true,
    confirm: false,
  },
];

function choiceRowId(scope: ApprovalScope, setting: ApprovalSetting): string {
  return `approval-choice:${scope}:${setting}`;
}

function makeRows(scope: ApprovalScope): ScreenRow[] {
  return approvalChoices(scope).map((choice) => ({
    id: choiceRowId(scope, choice.setting),
    text: choice.label,
    detail: choice.sentence,
    selected: false,
  }));
}

/** Explain Pi approval settings and return a validated, uncommitted preference. */
export function createPiApprovalChoiceKeyboardGuide(
  initialScope: ApprovalScope,
  emit: (outcome: PiApprovalChoiceKeyboardOutcome) => void,
): PiApprovalChoiceKeyboardGuide {
  let scope = initialScope;
  approvalChoices(scope);
  let notice: string | undefined;
  let finished = false;

  const makeView = (): ScreenView => ({
    title: `Approval choices for ${scope}`,
    query: "Use arrow keys to review; Enter on an action applies it.",
    notices: notice === undefined ? [] : [notice],
    rows: makeRows(scope),
    actions: ACTIONS.map((action) => ({ ...action })),
  });

  let screen: ReturnType<typeof createScreen>;

  function changeScope(delta: -1 | 1): void {
    const index = SCOPE_ORDER.indexOf(scope);
    scope =
      SCOPE_ORDER[(index + delta + SCOPE_ORDER.length) % SCOPE_ORDER.length]!;
    notice = undefined;
    screen.update(makeView());
  }

  function onEvent(event: ScreenEvent): void {
    if (finished) return;
    if (event.type === "close") {
      finished = true;
      emit({ type: "close" });
      return;
    }
    if (event.type !== "action") return;
    if (event.actionId === "next-scope") {
      changeScope(1);
      return;
    }
    if (event.actionId === "previous-scope") {
      changeScope(-1);
      return;
    }
    if (event.actionId === "cancel") {
      finished = true;
      emit({ type: "close" });
      return;
    }
    if (event.actionId !== "choose" || event.rowId === null) return;

    const choice = approvalChoices(scope).find(
      (candidate) => choiceRowId(scope, candidate.setting) === event.rowId,
    );
    const result = readApprovalChoice(
      choice === undefined ? {} : { setting: [choice.setting] },
      scope,
    );
    if (!result.ok) {
      notice = result.message;
      screen.update(makeView());
      return;
    }
    finished = true;
    emit({ type: "preference", scope, setting: result.setting });
  }

  screen = createScreen(makeView(), onEvent);
  return {
    render: (width) => screen.render(width),
    handleInput: (data) => screen.handleInput(data),
    view: makeView,
  };
}

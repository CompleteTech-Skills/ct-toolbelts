import { checkDisabledFocusReturn } from "./picker-disabled-focus-return.ts";
import {
  keyboardActionForId,
  type LocatedKeyboardAction,
} from "./picker-keyboard-action-equivalence.ts";
import type { PickerView } from "./picker-view.ts";

export type KeyboardActionReturnAudit = {
  readonly focusedId: string;
  readonly outcome:
    "action-changed" | "same-action" | "heading-fallback" | "no-action";
  readonly focus: ReturnType<typeof checkDisabledFocusReturn>;
  readonly oldControl: ControlSummary | null;
  readonly newControl: ControlSummary | null;
  readonly message: string;
};

type ControlSummary = Pick<LocatedKeyboardAction, "id" | "label" | "position">;

function summary(control: LocatedKeyboardAction | null): ControlSummary | null {
  if (!control) return null;
  return { id: control.id, label: control.label, position: control.position };
}

/** Compare a focused destination and its action across two rendered picker states. */
export function auditKeyboardActionReturn(
  before: PickerView,
  after: PickerView,
  focusedId: string,
): KeyboardActionReturnAudit {
  const focus = checkDisabledFocusReturn(before, after, focusedId);
  const oldAction = keyboardActionForId(before, focusedId);
  const newAction = keyboardActionForId(after, focusedId);
  const oldControl = summary(oldAction);
  const newControl = summary(newAction);
  if (focus.destination.kind === "heading") {
    return {
      focusedId,
      outcome: "heading-fallback",
      focus,
      oldControl,
      newControl,
      message: `Focus returns to the heading because control "${focusedId}" is unavailable.`,
    };
  }
  if (!oldAction || !newAction) {
    return {
      focusedId,
      outcome: "no-action",
      focus,
      oldControl,
      newControl,
      message: `Control "${focusedId}" does not expose a comparable keyboard action in both views.`,
    };
  }
  if (oldAction.target !== newAction.target) {
    return {
      focusedId,
      outcome: "action-changed",
      focus,
      oldControl,
      newControl,
      message: `The returning control now performs a different action: "${oldAction.label}" at keyboard position ${oldAction.position} became "${newAction.label}" at keyboard position ${newAction.position}.`,
    };
  }
  return {
    focusedId,
    outcome: "same-action",
    focus,
    oldControl,
    newControl,
    message: `Control "${focusedId}" returns with the same action.`,
  };
}

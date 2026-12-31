/** Join approval scenario reading with the active scope's approval form. */

import type { ApprovalScenarioName } from "./choice-scenario-reading-view.ts";
import { choiceScenarioReadingView } from "./choice-scenario-reading-view.ts";
import {
  approvalChoiceScopeSwitchView,
  submitApprovalChoiceAfterScopeSwitch,
  type ApprovalChoiceExampleOverrides,
  type ApprovalDraftChoice,
  type ApprovalScopeSwitchOptions,
  type ApprovalScopeSwitchResult,
  type ApprovalScopeSwitchSubmitResult,
} from "./approval-choice-scope-switch.ts";
import type { ApprovalChoiceExampleTarget } from "./approval-choice-examples.ts";
import type { ApprovalScopeTarget } from "./approval-scope-form.ts";
import type { ActionValues, PickerView } from "./picker-view.ts";

export type ChoiceScopeExampleReturnOptions = {
  readonly draft?: ApprovalDraftChoice | null;
  readonly examples?: ApprovalChoiceExampleOverrides;
  readonly message?: string | null;
  readonly error?: boolean;
  readonly returningAfterCancel?: boolean;
};

export type ChoiceScopeExampleReturnResult = {
  readonly transition: ApprovalScopeSwitchResult;
  readonly view: PickerView;
  /** The approval radio group to focus when returning from the example. */
  readonly focusId: string;
};

export type ChoiceScopeExampleReturnSubmitResult =
  ApprovalScopeSwitchSubmitResult & { readonly focusId: string };

function exampleTarget(
  target: ApprovalScopeTarget,
): ApprovalChoiceExampleTarget {
  return {
    scope: target.scope,
    subjectId: target.subjectId,
    subjectName: target.subjectName,
  };
}

function uniqueExampleTargets(
  previous: ApprovalScopeTarget,
  next: ApprovalScopeTarget,
  examples: ApprovalChoiceExampleOverrides | undefined,
): readonly ApprovalChoiceExampleTarget[] {
  // Example overrides describe the active form only; applying them to the
  // previous target can make a valid skill target invalid (for example itemId).
  const active = { ...exampleTarget(next), ...examples };
  if (previous.subjectId === next.subjectId) return [active];
  return [exampleTarget(previous), active];
}

function focusId(target: ApprovalScopeTarget): string {
  return `approval-${target.scope}-one-time`;
}

function switchOptions(
  options: ChoiceScopeExampleReturnOptions,
): ApprovalScopeSwitchOptions {
  return {
    draft: options.draft,
    examples: options.examples,
    message: options.message,
    error: options.error,
    returningAfterCancel: options.returningAfterCancel,
  };
}

/** Render the example reader alongside fields bound to the currently active scope. */
export function choiceScopeExampleReturnView(
  previousTarget: ApprovalScopeTarget,
  activeTarget: ApprovalScopeTarget,
  scenario: ApprovalScenarioName = "same-version",
  options: ChoiceScopeExampleReturnOptions = {},
): ChoiceScopeExampleReturnResult {
  const switchResult = approvalChoiceScopeSwitchView(
    previousTarget,
    activeTarget,
    switchOptions(options),
  );
  const reader = choiceScenarioReadingView(
    uniqueExampleTargets(previousTarget, activeTarget, options.examples),
    activeTarget.subjectId,
    scenario,
  );
  const readerControl = reader.body[1]!;
  const readerExample = reader.body[2]!;
  const switchBody = switchResult.view.body;
  const view: PickerView = {
    title: switchResult.view.title,
    body: [
      ...switchBody.slice(0, 2),
      readerControl,
      readerExample,
      ...switchBody.slice(2),
    ],
    announcement: `${switchResult.transition.announcement} ${reader.announcement}`,
  };
  return Object.freeze({
    transition: switchResult.transition,
    view,
    focusId: focusId(activeTarget),
  });
}

/** Validate the local approval form and return its proposed draft for the active target. */
export function submitChoiceScopeExampleReturn(
  values: ActionValues,
  previousTarget: ApprovalScopeTarget,
  activeTarget: ApprovalScopeTarget,
  options: ChoiceScopeExampleReturnOptions = {},
): ChoiceScopeExampleReturnSubmitResult {
  const submitted = submitApprovalChoiceAfterScopeSwitch(
    values,
    previousTarget,
    activeTarget,
    switchOptions(options),
  );
  return Object.freeze({ ...submitted, focusId: focusId(activeTarget) });
}

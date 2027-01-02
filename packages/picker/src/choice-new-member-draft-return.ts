/** In-memory navigation between one approval draft and hypothetical next uses. */
import { approvalChoiceExamplesView } from "./approval-choice-examples.ts";
import {
  describeApprovalScopeSwitch,
  type ApprovalDraftChoice,
  type ApprovalScopeSwitchResult,
} from "./approval-choice-scope-switch.ts";
import { approvalChoices, readApprovalChoice } from "./approval-choices.ts";
import {
  APPROVAL_SCOPE_CANCEL_ACTION,
  APPROVAL_SCOPE_SUBMIT_ACTION,
  approvalScopeFormView,
  submitApprovalScopeForm,
  type ApprovalScopeFormSubmission,
  type ApprovalScopeTarget,
  type ProposedApprovalPreference,
} from "./approval-scope-form.ts";
import { choiceNewMemberWalkthroughView } from "./choice-new-member-walkthrough.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const CHOICE_NEW_MEMBER_OPEN_ACTION = "compare-new-member-choices";
export const CHOICE_NEW_MEMBER_RETURN_ACTION = "return-to-new-member-draft";

export type ChoiceNewMemberDraftState = {
  readonly mode: "form" | "examples";
  readonly activeTarget: ApprovalScopeTarget;
  readonly draft: ApprovalDraftChoice | null;
};

export type ChoiceNewMemberDraftResult = {
  readonly status:
    | "viewing-form"
    | "viewing-examples"
    | "subject-changed"
    | "returned"
    | ApprovalScopeFormSubmission["status"];
  readonly state: ChoiceNewMemberDraftState;
  readonly view: PickerView;
  readonly proposal: ProposedApprovalPreference | null;
};

// Give each submitter its own action so comparing can never submit a proposal.
// Only the comparison can bypass the required radio group.
function addCompareButton(node: ViewNode): ViewNode {
  if (typeof node === "string" || node.tag !== "form") return node;
  const action = node.children.find(
    (child) =>
      typeof child !== "string" &&
      child.tag === "input" &&
      child.attrs.name === "action" &&
      child.attrs.value === APPROVAL_SCOPE_SUBMIT_ACTION,
  );
  if (!action) return node;
  return el(
    "form",
    node.attrs,
    ...node.children
      .filter((child) => child !== action)
      .map((child) =>
        typeof child !== "string" && child.tag === "button"
          ? el(
              "button",
              {
                ...child.attrs,
                name: "action",
                value: APPROVAL_SCOPE_SUBMIT_ACTION,
              },
              ...child.children,
            )
          : child,
      ),
    el(
      "button",
      {
        type: "submit",
        name: "action",
        value: CHOICE_NEW_MEMBER_OPEN_ACTION,
        formnovalidate: true,
      },
      "Compare examples and keep my draft",
    ),
  );
}

function draftLabel(draft: ApprovalDraftChoice | null): string | undefined {
  if (!draft) return undefined;
  return approvalChoices(draft.scope).find(
    ({ setting }) => setting === draft.setting,
  )?.label;
}

function examplesView(
  { activeTarget, draft }: ChoiceNewMemberDraftState,
  downloadNote: string,
  message: string | null,
  error: boolean,
): PickerView {
  const { reviewId, scope, subjectId, subjectName } = activeTarget;
  const binding = { reviewId, scope, subjectId };
  // Keep the original IDs in the forms even when the display needs cleaning.
  const heading =
    `Compare choices for ${subjectName} (${scope}, ${subjectId}, review ${reviewId})`.replace(
      /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu,
      "",
    );
  const label = draftLabel(draft);
  // The named walkthrough starts with an update. Give it the same unchanged
  // baseline as the general comparison, keeping the draft outside the examples.
  const comparison =
    scope === "belt" || scope === "skill"
      ? [
          el(
            "p",
            {},
            "Suppose you already approved an item and it passes its scan. Under every choice, the same version loads without asking again.",
          ),
          choiceNewMemberWalkthroughView({ scope }),
          el("p", {}, downloadNote),
        ]
      : [approvalChoiceExamplesView({ ...binding, subjectName })];
  return {
    title: "Compare approval choices",
    body: [
      el("h2", {}, heading),
      el(
        "p",
        {},
        "These examples are hypothetical. Nothing is approved, downloaded or loaded.",
      ),
      ...(message
        ? [el("p", { role: error ? "alert" : "status" }, message)]
        : []),
      el(
        "p",
        {},
        label ? `Your unsent draft is “${label}”.` : "No draft choice yet.",
      ),
      ...comparison,
      actionForm(
        CHOICE_NEW_MEMBER_RETURN_ACTION,
        binding,
        el("button", { type: "submit" }, "Return to draft"),
      ),
      actionForm(
        APPROVAL_SCOPE_CANCEL_ACTION,
        binding,
        el("button", { type: "submit" }, "Cancel and clear draft"),
      ),
    ],
    announcement: [message, heading].filter(Boolean).join(" "),
  };
}

function result(
  transition: ApprovalScopeSwitchResult,
  mode: ChoiceNewMemberDraftState["mode"],
  status: ChoiceNewMemberDraftResult["status"],
  message: string | null = null,
  proposal: ProposedApprovalPreference | null = null,
): ChoiceNewMemberDraftResult {
  const {
    nextTarget: activeTarget,
    activeDraft: draft,
    downloadNote,
  } = transition;
  const state = Object.freeze({ mode, activeTarget, draft });
  const error = status === "invalid" || status === "stale";
  let view: PickerView;
  if (mode === "examples") {
    view = examplesView(state, downloadNote, message, error);
  } else {
    const form = approvalScopeFormView(activeTarget, {
      formId: "member-draft",
      selected: draft?.setting,
      message,
      error,
    });
    view = { ...form, body: form.body.map(addCompareButton) };
  }
  return Object.freeze({ status, state, view, proposal });
}

/** Start from an optional unsent choice bound to this exact review and subject. */
export function choiceNewMemberDraftReturnView(
  target: ApprovalScopeTarget,
  draft: ApprovalDraftChoice | null = null,
): ChoiceNewMemberDraftResult {
  const transition = describeApprovalScopeSwitch(target, target, { draft });
  return result(transition, "form", "viewing-form");
}

function single(values: ActionValues, key: string): string | null {
  const field = Object.hasOwn(values, key) ? values[key] : null;
  return Array.isArray(field) &&
    field.length === 1 &&
    typeof field[0] === "string"
    ? field[0]
    : null;
}

/** A target refresh takes precedence over any action from the old screen. */
export function handleChoiceNewMemberDraftAction(
  previous: ChoiceNewMemberDraftState,
  values: ActionValues,
  target: ApprovalScopeTarget = previous.activeTarget,
): ChoiceNewMemberDraftResult {
  const transition = describeApprovalScopeSwitch(
    previous.activeTarget,
    target,
    { draft: previous.draft },
  );
  const { nextTarget: activeTarget, activeDraft: draft } = transition;
  const { mode } = previous;
  if (!transition.sameSubject) {
    return result(transition, mode, "subject-changed", transition.reason);
  }
  const action =
    values && typeof values === "object" && !Array.isArray(values)
      ? single(values, "action")
      : null;
  if (
    action === APPROVAL_SCOPE_CANCEL_ACTION ||
    (mode === "form" && action === APPROVAL_SCOPE_SUBMIT_ACTION)
  ) {
    const submission = submitApprovalScopeForm(values, activeTarget);
    if (submission.status === "cancelled" || submission.status === "proposed") {
      return result(
        { ...transition, activeDraft: null },
        "form",
        submission.status,
        submission.message,
        submission.status === "proposed" ? submission.proposal : null,
      );
    }
    return result(transition, mode, submission.status, submission.message);
  }
  const expected =
    mode === "form"
      ? CHOICE_NEW_MEMBER_OPEN_ACTION
      : CHOICE_NEW_MEMBER_RETURN_ACTION;
  if (action !== expected) {
    return result(transition, mode, "invalid", "Choose an available action.");
  }
  const { reviewId, scope, subjectId, subjectName } = activeTarget;
  if (
    single(values, "reviewId") !== reviewId ||
    single(values, "scope") !== scope ||
    single(values, "subjectId") !== subjectId
  ) {
    return result(
      transition,
      mode,
      "stale",
      "This action is out of date. Review the current target.",
    );
  }
  if (mode === "examples") {
    const label = draftLabel(draft);
    return result(
      transition,
      "form",
      "returned",
      !label
        ? "Returned to the form without a draft. No preference was saved."
        : draft?.setting === "never-ask"
          ? `Choose “${label}” again if you want to propose it.`
          : `Returned to your unsent “${label}” draft.`,
    );
  }
  let selected = draft;
  if (Object.hasOwn(values, "setting")) {
    const choice = readApprovalChoice(values, scope);
    if (!choice.ok) return result(transition, mode, "invalid", choice.message);
    selected = Object.freeze({
      reviewId,
      scope,
      subjectId,
      subjectName,
      setting: choice.setting,
    });
  }
  return result(
    { ...transition, activeDraft: selected },
    "examples",
    "viewing-examples",
  );
}

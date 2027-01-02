/** Standalone offline page combining approval-choice-scope-switch with the scenario reading view. */

import type {
  ApprovalScope,
  ApprovalSetting,
} from "../../core/src/approval-decisions.ts";
import {
  buildApprovalChoiceExamples,
  type ApprovalChoiceExampleTarget,
} from "./approval-choice-examples.ts";
import { approvalChoices } from "./approval-choices.ts";
import {
  approvalChoiceScopeSwitchView,
  describeApprovalScopeSwitch,
  submitApprovalChoiceAfterScopeSwitch,
  type ApprovalChoiceExampleOverrides,
  type ApprovalDraftChoice,
  type ApprovalScopeSwitchResult,
} from "./approval-choice-scope-switch.ts";
import {
  APPROVAL_SCOPE_CANCEL_ACTION,
  APPROVAL_SCOPE_SUBMIT_ACTION,
  type ApprovalScopeTarget,
  type ProposedApprovalPreference,
} from "./approval-scope-form.ts";
import {
  CHOICE_SCENARIO_READING_ACTION,
  choiceScenarioReadingView,
  readChoiceScenarioReadingAction,
  type ApprovalScenarioName,
} from "./choice-scenario-reading-view.ts";
import { choiceOperationComparisonView } from "./choice-operation-comparison.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export const CHOICE_EXPLANATION_OPEN_ACTION = "open-choice-examples";
export const CHOICE_EXPLANATION_RETURN_ACTION = "return-to-choice-draft";
export const CHOICE_OPERATION_COMPARISON_ACTION = "compare-download-and-use";

export type ChoiceExplanationPageMode = "form" | "examples" | "comparison";

export type ChoiceExplanationPageStatus =
  | "viewing-form"
  | "viewing-examples"
  | "viewing-comparison"
  | "returned"
  | "subject-changed"
  | "proposed"
  | "cancelled"
  | "invalid"
  | "stale";

export type ChoiceExplanationPageState = {
  readonly mode: ChoiceExplanationPageMode;
  readonly previousTarget: ApprovalScopeTarget;
  readonly activeTarget: ApprovalScopeTarget;
  readonly draft: ApprovalDraftChoice | null;
  readonly scenario: ApprovalScenarioName;
  readonly exampleTargetId: string;
  readonly availableTargets: readonly ApprovalScopeTarget[];
  readonly returningAfterCancel: boolean;
  readonly subjectChangedWhileOpen: boolean;
  readonly examples?: ApprovalChoiceExampleOverrides;
  readonly message: string | null;
  readonly error: boolean;
};

export type ChoiceExplanationInitOptions = {
  readonly previousTarget?: ApprovalScopeTarget;
  readonly draft?: ApprovalDraftChoice | null;
  readonly mode?: ChoiceExplanationPageMode;
  readonly scenario?: ApprovalScenarioName;
  readonly exampleTargetId?: string;
  readonly availableTargets?: readonly ApprovalScopeTarget[];
  readonly returningAfterCancel?: boolean;
  readonly subjectChangedWhileOpen?: boolean;
  readonly examples?: ApprovalChoiceExampleOverrides;
  readonly message?: string | null;
  readonly error?: boolean;
};

export type ChoiceExplanationActionOptions = {
  readonly suppliedTarget?: ApprovalScopeTarget;
  readonly examples?: ApprovalChoiceExampleOverrides;
};

export type ChoiceExplanationPageResult = {
  readonly status: ChoiceExplanationPageStatus;
  readonly state: ChoiceExplanationPageState;
  readonly view: PickerView;
  readonly transition: ApprovalScopeSwitchResult;
  readonly proposal: ProposedApprovalPreference | null;
  readonly message: string | null;
  readonly downloadNote: string;
  readonly downloadConsequencesForNewMembers: string;
  readonly neverAskPreselected: false;
  readonly savesSettings: false;
  readonly submitsApprovals: false;
  readonly permissionWrites: 0;
};

const validSettings = new Set<string>([
  "one-time",
  "one-time-plus-updates",
  "never-ask",
]);

const validScenarios = new Set<string>([
  "same-version",
  "update",
  "new-sibling",
]);

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function normalizeName(value: string): string {
  return cleanText(value).trim().replace(/\s+/g, " ").toLowerCase();
}

function isSameTarget(a: ApprovalScopeTarget, b: ApprovalScopeTarget): boolean {
  return (
    a.reviewId === b.reviewId &&
    a.scope === b.scope &&
    a.subjectId === b.subjectId
  );
}

function targetKey(target: {
  readonly reviewId: string;
  readonly scope: ApprovalScope;
  readonly subjectId: string;
}): string {
  return JSON.stringify([target.reviewId, target.scope, target.subjectId]);
}

function assertNonBlank(
  value: unknown,
  field: string,
): asserts value is string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(
      `Choice explanation ${field} must be a non-empty string`,
    );
  }
}

function assertTarget(target: ApprovalScopeTarget): void {
  if (target === null || typeof target !== "object" || Array.isArray(target)) {
    throw new TypeError("Approval target must be an object");
  }
  approvalChoices(target.scope);
  assertNonBlank(target.reviewId, "reviewId");
  assertNonBlank(target.subjectId, "subjectId");
  assertNonBlank(target.subjectName, "subjectName");
  if (
    target.current !== null &&
    (typeof target.current !== "string" || !validSettings.has(target.current))
  ) {
    throw new TypeError(
      `Unknown current approval setting: ${String(target.current)}`,
    );
  }
}

function assertDraft(draft: ApprovalDraftChoice): void {
  if (draft === null || typeof draft !== "object" || Array.isArray(draft)) {
    throw new TypeError("Approval draft must be an object");
  }
  approvalChoices(draft.scope);
  assertNonBlank(draft.reviewId, "draft.reviewId");
  assertNonBlank(draft.subjectId, "draft.subjectId");
  assertNonBlank(draft.subjectName, "draft.subjectName");
  if (typeof draft.setting !== "string" || !validSettings.has(draft.setting)) {
    throw new TypeError(
      `Unknown draft approval setting: ${String(draft.setting)}`,
    );
  }
}

function singleValue(values: ActionValues, key: string): string | null {
  if (!Object.hasOwn(values, key)) return null;
  const raw = values[key];
  if (!Array.isArray(raw) || raw.length !== 1) return null;
  return typeof raw[0] === "string" ? raw[0] : null;
}

function matchesTargetBinding(
  values: ActionValues,
  target: ApprovalScopeTarget,
): boolean {
  const hasAny =
    Object.hasOwn(values, "reviewId") ||
    Object.hasOwn(values, "scope") ||
    Object.hasOwn(values, "subjectId");
  if (!hasAny) return false;
  return (
    singleValue(values, "reviewId") === target.reviewId &&
    singleValue(values, "scope") === target.scope &&
    singleValue(values, "subjectId") === target.subjectId
  );
}

function bindingFields(
  target: ApprovalScopeTarget,
): Readonly<Record<string, string>> {
  return {
    reviewId: target.reviewId,
    scope: target.scope,
    subjectId: target.subjectId,
  };
}

function labelForSetting(
  scope: ApprovalScope,
  setting: ApprovalSetting,
): string {
  return (
    approvalChoices(scope).find((choice) => choice.setting === setting)
      ?.label ??
    approvalChoices("belt").find((choice) => choice.setting === setting)
      ?.label ??
    setting
  );
}

function normalizeScenarioForScope(
  scope: ApprovalScope,
  requested: ApprovalScenarioName,
): ApprovalScenarioName {
  if (scope === "skill" && requested === "new-sibling") {
    return "same-version";
  }
  return requested;
}

function uniqueTargets(
  activeTarget: ApprovalScopeTarget,
  previousTarget: ApprovalScopeTarget,
  extra: readonly ApprovalScopeTarget[] = [],
): readonly ApprovalScopeTarget[] {
  const byId = new Map<string, ApprovalScopeTarget>();
  for (const target of [activeTarget, previousTarget, ...extra]) {
    assertTarget(target);
    const key = targetKey(target);
    if (!byId.has(key)) {
      byId.set(key, Object.freeze({ ...target }));
    }
  }
  return Object.freeze([...byId.values()]);
}

function toExampleTargets(
  targets: readonly ApprovalScopeTarget[],
  activeTargetKey: string,
  examples?: ApprovalChoiceExampleOverrides,
): readonly ApprovalChoiceExampleTarget[] {
  return targets.map((target) => ({
    reviewId: target.reviewId,
    scope: target.scope,
    subjectId: target.subjectId,
    subjectName: cleanText(target.subjectName),
    ...(targetKey(target) === activeTargetKey && examples !== undefined
      ? examples
      : {}),
  }));
}

function findDuplicateNameTargets(
  targets: readonly ApprovalScopeTarget[],
): readonly ApprovalScopeTarget[] {
  const counts = new Map<string, number>();
  for (const target of targets) {
    const key = normalizeName(target.subjectName);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return targets.filter(
    (target) => (counts.get(normalizeName(target.subjectName)) ?? 0) > 1,
  );
}

function downloadConsequencesText(
  target: ApprovalScopeTarget,
  examples?: ApprovalChoiceExampleOverrides,
): { downloadNote: string; downloadConsequencesForNewMembers: string } {
  const built = buildApprovalChoiceExamples({
    scope: target.scope,
    subjectId: target.subjectId,
    subjectName: target.subjectName,
    ...examples,
  });
  const downloadConsequencesForNewMembers =
    target.scope === "skill"
      ? `A single skill cannot gain new members. Only One time and One time plus updates apply, so there is no automatic download of new items for ${cleanText(target.subjectName)}.`
      : `For new members added to this ${target.scope} (${cleanText(target.subjectName)}), One time and One time plus updates ask before downloading new items. Never ask downloads and loads new items from this ${target.scope} without asking again. A failed security scan still pauses every item.`;
  return {
    downloadNote: built.downloadNote,
    downloadConsequencesForNewMembers,
  };
}

function buildDownloadConsequencesSection(
  target: ApprovalScopeTarget,
  downloadConsequencesForNewMembers: string,
): ViewElement {
  return el(
    "section",
    {},
    el("h3", {}, "Download consequences for new members"),
    el("p", {}, downloadConsequencesForNewMembers),
    el(
      "p",
      {},
      `Active target identity: ${target.scope}: ${cleanText(target.subjectName)} (ID: ${cleanText(target.subjectId)}, review: ${cleanText(target.reviewId)}).`,
    ),
  );
}

function buildDisambiguationSection(
  targets: readonly ApprovalScopeTarget[],
): ViewElement | null {
  const duplicates = findDuplicateNameTargets(targets);
  if (duplicates.length === 0) return null;
  return el(
    "section",
    {},
    el("h3", {}, "Subjects sharing the same display name"),
    el(
      "p",
      {},
      "More than one subject uses the same display name. Check the scope, subject ID, and review ID before deciding.",
    ),
    el(
      "ul",
      {},
      ...duplicates.map((target) =>
        el(
          "li",
          {},
          `${cleanText(target.subjectName)} — ${target.scope}, ID: ${cleanText(target.subjectId)}, review: ${cleanText(target.reviewId)}`,
        ),
      ),
    ),
  );
}

function buildDraftStatusText(state: ChoiceExplanationPageState): string {
  if (state.subjectChangedWhileOpen) {
    return "The subject changed while examples were open. Your previous unsent draft was cleared. Never ask is not selected.";
  }
  if (state.draft === null) {
    return state.returningAfterCancel
      ? "No unsent draft is held after cancellation. Never ask is not selected."
      : "No unsent draft choice is selected yet. You can read examples and return without choosing Never ask.";
  }
  const label = labelForSetting(state.activeTarget.scope, state.draft.setting);
  if (state.draft.setting === "never-ask") {
    return `Unsent draft noted: ${label} for ${state.activeTarget.scope}: ${cleanText(state.activeTarget.subjectName)} (ID: ${cleanText(state.activeTarget.subjectId)}). Never ask is never preselected when returning to the form.`;
  }
  return `Unsent draft preserved: ${label} for ${state.activeTarget.scope}: ${cleanText(state.activeTarget.subjectName)} (ID: ${cleanText(state.activeTarget.subjectId)}).`;
}

function buildOpenExamplesControls(
  state: ChoiceExplanationPageState,
): ViewElement {
  const target = state.activeTarget;
  const availableScenarios = buildApprovalChoiceExamples({
    scope: target.scope,
    subjectId: target.subjectId,
    subjectName: target.subjectName,
    ...state.examples,
  }).rows[0]!.scenarios;
  const chosenScenario = normalizeScenarioForScope(
    target.scope,
    state.scenario,
  );
  return el(
    "div",
    {},
    el(
      "div",
      {},
      el(
        "label",
        { for: "choice-explanation-open-scenario" },
        "Example scenario to inspect first",
      ),
      el(
        "select",
        { id: "choice-explanation-open-scenario", name: "scenario" },
        ...availableScenarios.map((entry) =>
          el(
            "option",
            {
              value: entry.scenario,
              ...(entry.scenario === chosenScenario ? { selected: true } : {}),
            },
            entry.label,
          ),
        ),
      ),
    ),
    el(
      "button",
      {
        type: "submit",
        name: "choiceAction",
        value: CHOICE_EXPLANATION_OPEN_ACTION,
      },
      "Read step-by-step examples (keeps your draft)",
    ),
  );
}

function addOpenExamplesControls(
  body: readonly ViewNode[],
  state: ChoiceExplanationPageState,
): ViewNode[] {
  const formIndex = body.findIndex(
    (node) =>
      typeof node !== "string" &&
      node.tag === "form" &&
      node.children.some(
        (child) =>
          typeof child !== "string" &&
          child.tag === "input" &&
          child.attrs.name === "action" &&
          child.attrs.value === APPROVAL_SCOPE_SUBMIT_ACTION,
      ),
  );
  if (formIndex < 0) {
    throw new Error(
      "Approval form is missing from the choice explanation view",
    );
  }
  const form = body[formIndex] as ViewElement;
  const nextBody = [...body];
  nextBody[formIndex] = el(
    form.tag,
    form.attrs,
    ...form.children,
    buildOpenExamplesControls(state),
    el(
      "button",
      {
        type: "submit",
        name: "choiceAction",
        value: CHOICE_OPERATION_COMPARISON_ACTION,
      },
      "Compare download and use outcomes",
    ),
  );
  return nextBody;
}

function buildReturnAndCancelControls(
  state: ChoiceExplanationPageState,
): readonly ViewElement[] {
  const binding = bindingFields(state.activeTarget);
  return [
    actionForm(
      CHOICE_EXPLANATION_RETURN_ACTION,
      binding,
      el("button", { type: "submit" }, "Return to draft form"),
    ),
    actionForm(
      APPROVAL_SCOPE_CANCEL_ACTION,
      binding,
      el("button", { type: "submit" }, "Cancel and clear draft"),
    ),
  ];
}

function makeResult(
  status: ChoiceExplanationPageStatus,
  state: ChoiceExplanationPageState,
  transition: ApprovalScopeSwitchResult,
  view: PickerView,
  proposal: ProposedApprovalPreference | null,
): ChoiceExplanationPageResult {
  const { downloadNote, downloadConsequencesForNewMembers } =
    downloadConsequencesText(state.activeTarget, state.examples);
  return Object.freeze({
    status,
    state: Object.freeze({ ...state }),
    view,
    transition,
    proposal,
    message: state.message,
    downloadNote,
    downloadConsequencesForNewMembers,
    neverAskPreselected: false as const,
    savesSettings: false as const,
    submitsApprovals: false as const,
    permissionWrites: 0 as const,
  });
}

function renderFormModeView(
  state: ChoiceExplanationPageState,
  transition: ApprovalScopeSwitchResult,
  baseView: PickerView,
): PickerView {
  const { downloadConsequencesForNewMembers } = downloadConsequencesText(
    state.activeTarget,
    state.examples,
  );
  const disambiguation = buildDisambiguationSection(state.availableTargets);
  const body: ViewNode[] = [
    ...addOpenExamplesControls(baseView.body, state),
    ...(disambiguation === null ? [] : [disambiguation]),
    buildDownloadConsequencesSection(
      state.activeTarget,
      downloadConsequencesForNewMembers,
    ),
    el(
      "section",
      {},
      el("h3", {}, "Inspect examples without losing your draft"),
      el("p", {}, buildDraftStatusText(state)),
    ),
  ];
  return {
    title: "Choice explanations",
    body,
    announcement:
      state.message !== null
        ? `${state.message} ${transition.announcement}`
        : transition.announcement,
  };
}

function renderExamplesModeView(
  state: ChoiceExplanationPageState,
  transition: ApprovalScopeSwitchResult,
): PickerView {
  const exampleTargets = toExampleTargets(
    state.availableTargets,
    targetKey(state.activeTarget),
    state.examples,
  );
  const activeExampleTarget =
    exampleTargets.find(
      (entry) =>
        targetKey({ ...entry, reviewId: entry.reviewId ?? "" }) ===
        state.exampleTargetId,
    ) ?? exampleTargets[0]!;
  const scenario = normalizeScenarioForScope(
    activeExampleTarget.scope,
    state.scenario,
  );
  const readingView = choiceScenarioReadingView(
    exampleTargets,
    targetKey({
      ...activeExampleTarget,
      reviewId: activeExampleTarget.reviewId ?? "",
    }),
    scenario,
  );
  const { downloadConsequencesForNewMembers } = downloadConsequencesText(
    state.activeTarget,
    state.examples,
  );
  const disambiguation = buildDisambiguationSection(state.availableTargets);

  const messageNodes: ViewNode[] = [];
  if (state.message !== null) {
    messageNodes.push(
      el(
        "p",
        state.error ? { class: "error", role: "alert" } : { role: "status" },
        cleanText(state.message),
      ),
    );
  }

  const body: ViewNode[] = [
    ...messageNodes,
    el(
      "section",
      {},
      el("h2", {}, "Draft status while reading examples"),
      el("p", {}, buildDraftStatusText(state)),
      el(
        "p",
        {},
        "Reading examples does not change permissions, submit approvals, or preselect Never ask.",
      ),
      ...buildReturnAndCancelControls(state),
    ),
    ...(disambiguation === null ? [] : [disambiguation]),
    buildDownloadConsequencesSection(
      state.activeTarget,
      downloadConsequencesForNewMembers,
    ),
    ...readingView.body,
  ];

  const announcementParts = [
    state.message,
    readingView.announcement,
    transition.sameDisplayNameDifferentSubject
      ? "Different subject with the same display name."
      : null,
    "Never ask is not selected.",
  ].filter(
    (part): part is string => typeof part === "string" && part.length > 0,
  );

  return {
    title: "Choice explanations",
    body,
    announcement: announcementParts.join(" "),
  };
}

function renderComparisonModeView(
  state: ChoiceExplanationPageState,
  transition: ApprovalScopeSwitchResult,
): PickerView {
  const target = state.activeTarget;
  const comparison = choiceOperationComparisonView({
    scope: target.scope,
    subjectId: target.subjectId,
    subjectName: target.subjectName,
    ...(state.examples?.approvedVersion !== undefined
      ? { approvedVersion: state.examples.approvedVersion }
      : {}),
    ...(state.examples?.nextVersion !== undefined
      ? { nextVersion: state.examples.nextVersion }
      : {}),
    ...(state.examples?.itemId !== undefined
      ? { itemId: state.examples.itemId }
      : {}),
  });
  return {
    title: "Choice explanations",
    body: [
      el(
        "section",
        {},
        el("h2", {}, "Draft status while comparing operations"),
        el("p", {}, buildDraftStatusText(state)),
        ...buildReturnAndCancelControls(state),
      ),
      comparison,
      buildDownloadConsequencesSection(
        target,
        downloadConsequencesText(target, state.examples)
          .downloadConsequencesForNewMembers,
      ),
    ],
    announcement: `${state.message ?? "Showing download and use outcomes."} ${transition.announcement}`,
  };
}

function renderPageResult(
  status: ChoiceExplanationPageStatus,
  state: ChoiceExplanationPageState,
  proposal: ProposedApprovalPreference | null = null,
  overrideTransition?: ApprovalScopeSwitchResult,
): ChoiceExplanationPageResult {
  const { transition: computedTransition, view: switchView } =
    approvalChoiceScopeSwitchView(state.previousTarget, state.activeTarget, {
      draft: state.draft,
      returningAfterCancel: state.returningAfterCancel,
      examples: state.examples,
      message: state.message,
      error: state.error,
    });
  const transition = overrideTransition ?? computedTransition;
  const view =
    state.mode === "examples"
      ? renderExamplesModeView(state, transition)
      : state.mode === "comparison"
        ? renderComparisonModeView(state, transition)
        : renderFormModeView(state, transition, switchView);
  return makeResult(status, state, transition, view, proposal);
}

/** Create the initial state for the standalone choice explanation page. */
export function createChoiceExplanationState(
  target: ApprovalScopeTarget,
  options: ChoiceExplanationInitOptions = {},
): ChoiceExplanationPageState {
  assertTarget(target);
  const previousTarget = options.previousTarget ?? target;
  assertTarget(previousTarget);

  const availableTargets = uniqueTargets(
    target,
    previousTarget,
    options.availableTargets,
  );

  let draft: ApprovalDraftChoice | null = null;
  if (options.draft !== undefined && options.draft !== null) {
    assertDraft(options.draft);
    const transition = describeApprovalScopeSwitch(previousTarget, target, {
      draft: options.draft,
      returningAfterCancel: options.returningAfterCancel === true,
      examples: options.examples,
    });
    draft = transition.activeDraft;
  }

  const requestedScenario = options.scenario ?? "same-version";
  if (
    typeof requestedScenario !== "string" ||
    !validScenarios.has(requestedScenario)
  ) {
    throw new TypeError(
      `Unknown approval scenario: ${String(requestedScenario)}`,
    );
  }

  const exampleTargetId =
    options.exampleTargetId !== undefined &&
    availableTargets.some(
      (entry) => targetKey(entry) === options.exampleTargetId,
    )
      ? options.exampleTargetId
      : targetKey(target);
  const exampleTarget = availableTargets.find(
    (entry) => targetKey(entry) === exampleTargetId,
  )!;
  const scenario = normalizeScenarioForScope(
    exampleTarget.scope,
    requestedScenario as ApprovalScenarioName,
  );

  return Object.freeze({
    mode: options.mode ?? "form",
    previousTarget: Object.freeze({ ...previousTarget }),
    activeTarget: Object.freeze({ ...target }),
    draft,
    scenario,
    exampleTargetId,
    availableTargets,
    returningAfterCancel: options.returningAfterCancel === true,
    subjectChangedWhileOpen: options.subjectChangedWhileOpen === true,
    ...(options.examples !== undefined ? { examples: options.examples } : {}),
    message:
      typeof options.message === "string" && options.message.trim().length > 0
        ? cleanText(options.message.trim())
        : null,
    error: options.error === true,
  });
}

/** Render the standalone choice explanation page from a validated state. */
export function renderChoiceExplanationPage(
  state: ChoiceExplanationPageState,
): ChoiceExplanationPageResult {
  const status: ChoiceExplanationPageStatus =
    state.mode === "examples"
      ? "viewing-examples"
      : state.mode === "comparison"
        ? "viewing-comparison"
        : "viewing-form";
  return renderPageResult(status, state, null);
}

/** Handle one form action on the standalone choice explanation page without writing permissions. */
export function handleChoiceExplanationAction(
  currentState: ChoiceExplanationPageState,
  values: ActionValues,
  options: ChoiceExplanationActionOptions = {},
): ChoiceExplanationPageResult {
  const suppliedTargetChanged =
    options.suppliedTarget !== undefined &&
    !isSameTarget(currentState.activeTarget, options.suppliedTarget);
  const examples =
    options.examples ??
    (suppliedTargetChanged ? undefined : currentState.examples);

  // Handle a supplied subject change while examples or the form are open.
  if (suppliedTargetChanged) {
    assertTarget(options.suppliedTarget);
    const nextTarget = Object.freeze({ ...options.suppliedTarget });
    const prevTarget = currentState.activeTarget;
    const transition = describeApprovalScopeSwitch(prevTarget, nextTarget, {
      draft: currentState.draft,
      returningAfterCancel: false,
      examples,
    });
    const nextAvailableTargets = uniqueTargets(
      nextTarget,
      prevTarget,
      currentState.availableTargets,
    );
    const nextScenario = normalizeScenarioForScope(
      nextTarget.scope,
      currentState.scenario,
    );
    const { examples: _previousExamples, ...stateWithoutExamples } =
      currentState;
    const subjectChangedWhileOpen = currentState.mode === "examples";
    const message = subjectChangedWhileOpen
      ? `The subject changed while examples were open. ${transition.reason}`
      : transition.reason;

    const nextState: ChoiceExplanationPageState = Object.freeze({
      ...stateWithoutExamples,
      previousTarget: prevTarget,
      activeTarget: nextTarget,
      draft: transition.activeDraft,
      scenario: nextScenario,
      exampleTargetId: targetKey(nextTarget),
      availableTargets: nextAvailableTargets,
      returningAfterCancel: false,
      subjectChangedWhileOpen,
      ...(examples !== undefined ? { examples } : {}),
      message,
      error: false,
    });
    return renderPageResult("subject-changed", nextState, null, transition);
  }

  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    const nextState: ChoiceExplanationPageState = Object.freeze({
      ...currentState,
      message: "The page action could not be read. Try again.",
      error: true,
    });
    return renderPageResult("invalid", nextState, null);
  }

  const action = Object.hasOwn(values, "choiceAction")
    ? singleValue(values, "choiceAction")
    : singleValue(values, "action");

  if (action === CHOICE_EXPLANATION_OPEN_ACTION) {
    if (!matchesTargetBinding(values, currentState.activeTarget)) {
      const nextState: ChoiceExplanationPageState = Object.freeze({
        ...currentState,
        message:
          "This example link is out of date for the active target. Review the current target before opening examples.",
        error: true,
      });
      return renderPageResult("stale", nextState, null);
    }

    let draft = currentState.draft;
    const rawSetting = Object.hasOwn(values, "setting")
      ? values.setting
      : undefined;
    if (Array.isArray(rawSetting) && rawSetting.length > 0) {
      if (rawSetting.length > 1) {
        const nextState: ChoiceExplanationPageState = Object.freeze({
          ...currentState,
          message: "Choose only one approval setting.",
          error: true,
        });
        return renderPageResult("invalid", nextState, null);
      }
      const candidate = rawSetting[0]!;
      const offered = approvalChoices(currentState.activeTarget.scope).find(
        (choice) => choice.setting === candidate,
      );
      if (!offered) {
        const nextState: ChoiceExplanationPageState = Object.freeze({
          ...currentState,
          message:
            currentState.activeTarget.scope === "skill" &&
            candidate === "never-ask"
              ? "Never ask is not available for a skill."
              : "Choose an approval setting offered for this scope.",
          error: true,
        });
        return renderPageResult("invalid", nextState, null);
      }
      draft = Object.freeze({
        reviewId: currentState.activeTarget.reviewId,
        scope: currentState.activeTarget.scope,
        subjectId: currentState.activeTarget.subjectId,
        subjectName: currentState.activeTarget.subjectName,
        setting: offered.setting,
      });
    }

    const requestedScenario = singleValue(values, "scenario");
    if (requestedScenario !== null && !validScenarios.has(requestedScenario)) {
      const nextState: ChoiceExplanationPageState = Object.freeze({
        ...currentState,
        message: "Choose an available scenario.",
        error: true,
      });
      return renderPageResult("invalid", nextState, null);
    }

    const scenario = normalizeScenarioForScope(
      currentState.activeTarget.scope,
      (requestedScenario as ApprovalScenarioName | null) ??
        currentState.scenario,
    );
    const message =
      draft === null
        ? "Opened examples with no draft choice selected. Never ask is not selected."
        : draft.setting === "never-ask"
          ? "Opened examples. Never ask is never preselected when you return to the form."
          : `Opened examples. Your unsent ${labelForSetting(currentState.activeTarget.scope, draft.setting)} draft is preserved.`;

    const nextState: ChoiceExplanationPageState = Object.freeze({
      ...currentState,
      mode: "examples",
      draft,
      scenario,
      exampleTargetId: targetKey(currentState.activeTarget),
      returningAfterCancel: false,
      subjectChangedWhileOpen: false,
      ...(examples !== undefined ? { examples } : {}),
      message,
      error: false,
    });
    return renderPageResult("viewing-examples", nextState, null);
  }

  if (action === CHOICE_SCENARIO_READING_ACTION) {
    const exampleTargets = toExampleTargets(
      currentState.availableTargets,
      targetKey(currentState.activeTarget),
      examples,
    );
    const readingAction = readChoiceScenarioReadingAction(
      values,
      exampleTargets,
    );
    if (!readingAction.ok) {
      const nextState: ChoiceExplanationPageState = Object.freeze({
        ...currentState,
        mode: "examples",
        message: readingAction.message,
        error: true,
      });
      return renderPageResult("invalid", nextState, null);
    }

    const nextState: ChoiceExplanationPageState = Object.freeze({
      ...currentState,
      mode: "examples",
      exampleTargetId: targetKey({
        reviewId: readingAction.reviewId ?? currentState.activeTarget.reviewId,
        scope: readingAction.scope,
        subjectId: readingAction.subjectId,
      }),
      scenario: readingAction.scenario,
      ...(examples !== undefined ? { examples } : {}),
      message: null,
      error: false,
    });
    return renderPageResult("viewing-examples", nextState, null);
  }

  if (action === CHOICE_OPERATION_COMPARISON_ACTION) {
    if (!matchesTargetBinding(values, currentState.activeTarget)) {
      const nextState: ChoiceExplanationPageState = Object.freeze({
        ...currentState,
        message:
          "This comparison is out of date for the active target. Review the current target before continuing.",
        error: true,
      });
      return renderPageResult("stale", nextState, null);
    }
    const rawSetting = values.setting;
    let draft = currentState.draft;
    if (rawSetting !== undefined) {
      if (!Array.isArray(rawSetting) || rawSetting.length !== 1) {
        const nextState = Object.freeze({
          ...currentState,
          message: "Choose only one approval setting.",
          error: true,
        });
        return renderPageResult("invalid", nextState, null);
      }
      const selected = approvalChoices(currentState.activeTarget.scope).find(
        (choice) => choice.setting === rawSetting[0],
      );
      if (!selected) {
        const nextState = Object.freeze({
          ...currentState,
          message: "Choose an approval setting offered for this scope.",
          error: true,
        });
        return renderPageResult("invalid", nextState, null);
      }
      draft = Object.freeze({
        reviewId: currentState.activeTarget.reviewId,
        scope: currentState.activeTarget.scope,
        subjectId: currentState.activeTarget.subjectId,
        subjectName: currentState.activeTarget.subjectName,
        setting: selected.setting,
      });
    }
    const nextState: ChoiceExplanationPageState = Object.freeze({
      ...currentState,
      mode: "comparison",
      draft,
      message:
        "Opened the read-only comparison. Your unsent draft is preserved.",
      error: false,
    });
    return renderPageResult("viewing-comparison", nextState, null);
  }

  if (action === CHOICE_EXPLANATION_RETURN_ACTION) {
    if (!matchesTargetBinding(values, currentState.activeTarget)) {
      const nextState: ChoiceExplanationPageState = Object.freeze({
        ...currentState,
        message:
          "This return action is out of date for the active target. Review the current target before continuing.",
        error: true,
      });
      return renderPageResult("stale", nextState, null);
    }

    const message = currentState.subjectChangedWhileOpen
      ? "Returned to the approval form for the new subject. Your previous draft was cleared."
      : currentState.draft === null
        ? "Returned to the approval form without a selected choice. Never ask is not selected."
        : currentState.draft.setting === "never-ask"
          ? "Returned to the approval form. Never ask is not preselected; choose it explicitly if you want to propose it."
          : `Returned to your unsent ${labelForSetting(currentState.activeTarget.scope, currentState.draft.setting)} draft.`;

    const nextState: ChoiceExplanationPageState = Object.freeze({
      ...currentState,
      mode: "form",
      returningAfterCancel: false,
      subjectChangedWhileOpen: false,
      ...(examples !== undefined ? { examples } : {}),
      message,
      error: false,
    });
    return renderPageResult("returned", nextState, null);
  }

  if (action === APPROVAL_SCOPE_CANCEL_ACTION) {
    if (!matchesTargetBinding(values, currentState.activeTarget)) {
      const nextState: ChoiceExplanationPageState = Object.freeze({
        ...currentState,
        message:
          "This approval form is out of date for the active target. Review the current target and try again.",
        error: true,
      });
      return renderPageResult("stale", nextState, null);
    }

    const result = submitApprovalChoiceAfterScopeSwitch(
      values,
      currentState.previousTarget,
      currentState.activeTarget,
      {
        draft: currentState.draft,
        returningAfterCancel: true,
        examples,
      },
    );
    const nextState: ChoiceExplanationPageState = Object.freeze({
      ...currentState,
      mode: "form",
      draft: null,
      returningAfterCancel: true,
      subjectChangedWhileOpen: false,
      ...(examples !== undefined ? { examples } : {}),
      message: result.submission.message,
      error: false,
    });
    return renderPageResult("cancelled", nextState, null);
  }

  if (action === APPROVAL_SCOPE_SUBMIT_ACTION) {
    const result = submitApprovalChoiceAfterScopeSwitch(
      values,
      currentState.previousTarget,
      currentState.activeTarget,
      {
        draft: currentState.draft,
        returningAfterCancel: currentState.returningAfterCancel,
        examples,
      },
    );
    const proposal =
      result.submission.status === "proposed"
        ? result.submission.proposal
        : null;
    const nextState: ChoiceExplanationPageState = Object.freeze({
      ...currentState,
      mode: "form",
      returningAfterCancel: false,
      subjectChangedWhileOpen: false,
      ...(examples !== undefined ? { examples } : {}),
      message: result.submission.message,
      error:
        result.submission.status === "invalid" ||
        result.submission.status === "stale",
    });
    return renderPageResult(result.submission.status, nextState, proposal);
  }

  const nextState: ChoiceExplanationPageState = Object.freeze({
    ...currentState,
    message: "Choose a valid approval explanation action.",
    error: true,
  });
  return renderPageResult("invalid", nextState, null);
}

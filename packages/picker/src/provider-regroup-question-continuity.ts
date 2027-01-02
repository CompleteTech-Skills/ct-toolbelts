/** Read-only question navigation that follows an item across provider regrouping. */

import {
  providerDisplayLabels,
  providerGroupKey,
  sortForApproval,
  type ApprovalItem,
  type ApprovalRequest,
} from "./belt-approval.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
} from "./picker-view.ts";

const SELECT_ACTION = "provider-regroup-question-select";
const FALLBACK_PROVIDER_LABEL = "Provider not known";

export type ProviderRegroupQuestion = {
  readonly id: string;
  readonly kind: ApprovalItem["kind"];
  readonly name: string;
  readonly provider: string | null;
  readonly providerLabel: string;
  readonly version: string;
  readonly trust: string;
  readonly flags: readonly string[];
};

export type ProviderRegroupQuestionState = {
  readonly requestId: string;
  readonly belt: string;
  readonly questions: readonly ProviderRegroupQuestion[];
  readonly selectedId: string | null;
  readonly selectedIndex: number;
  readonly message: string | null;
  readonly readOnly: true;
  readonly view: PickerView;
};

export type ProviderRegroupQuestionContinuity = {
  state(): ProviderRegroupQuestionState;
  view(): PickerView;
  handle(values: ActionValues): PickerView;
  refresh(request: ApprovalRequest): PickerView;
};

function singleValue(values: ActionValues, key: string): string | null {
  const value = Object.hasOwn(values, key) ? values[key] : undefined;
  return Array.isArray(value) &&
    value.length === 1 &&
    typeof value[0] === "string"
    ? value[0]
    : null;
}

function questionsFor(
  request: ApprovalRequest,
): readonly ProviderRegroupQuestion[] {
  const { ask } = sortForApproval(request.items);
  const labels = providerDisplayLabels(request.items);
  return Object.freeze(
    ask.map((item) =>
      Object.freeze({
        id: item.id,
        kind: item.kind,
        name: item.name,
        provider: item.provider,
        providerLabel:
          labels.get(providerGroupKey(item.provider)) ??
          FALLBACK_PROVIDER_LABEL,
        version: item.version,
        trust: item.trust,
        flags: Object.freeze([...item.flags]),
      }),
    ),
  );
}

function rowText(question: ProviderRegroupQuestion): string {
  return `${question.kind}: ${question.name} — ${question.providerLabel}; version ${question.version}; trust ${question.trust}; flags ${question.flags.length === 0 ? "none" : question.flags.join(", ")}`;
}

function makeView(
  state: Omit<ProviderRegroupQuestionState, "view">,
): PickerView {
  if (state.questions.length === 0) {
    return {
      title: "Review outstanding questions",
      body: [
        el("p", {}, `Review new items in ${state.belt}.`),
        ...(state.message === null
          ? []
          : [el("p", { role: "status" }, state.message)]),
        el("p", {}, "No open approval questions remain."),
      ],
      announcement: "No open approval questions remain.",
    };
  }
  const body = [
    el("p", {}, `Review new items in ${state.belt}.`),
    ...(state.message === null
      ? []
      : [el("p", { role: "status" }, state.message)]),
    el(
      "ol",
      {},
      ...state.questions.map((question, index) =>
        el(
          "li",
          {},
          actionForm(
            SELECT_ACTION,
            { request: state.requestId, item: question.id },
            el(
              "button",
              {
                type: "submit",
                ...(question.id === state.selectedId
                  ? { "aria-current": "true" }
                  : {}),
              },
              rowText(question),
            ),
          ),
          ...(index === state.selectedIndex
            ? [el("p", {}, "Current question")]
            : []),
        ),
      ),
    ),
  ];
  return {
    title: "Review outstanding questions",
    body,
    announcement: `${state.questions.length} open approval ${state.questions.length === 1 ? "question" : "questions"}. ${state.selectedIndex + 1} of ${state.questions.length} selected.`,
  };
}

/** Create deterministic, read-only navigation over supplied outstanding questions. */
export function createProviderRegroupQuestionContinuity(
  initialRequest: ApprovalRequest,
): ProviderRegroupQuestionContinuity {
  let requestId = initialRequest.requestId;
  let belt = initialRequest.belt;
  let questions = questionsFor(initialRequest);
  let selectedId: string | null = questions[0]?.id ?? null;
  let message: string | null = null;

  function state(): ProviderRegroupQuestionState {
    const selectedIndex =
      selectedId === null
        ? -1
        : questions.findIndex((question) => question.id === selectedId);
    const base = {
      requestId,
      belt,
      questions,
      selectedId: selectedIndex < 0 ? null : selectedId,
      selectedIndex,
      message,
      readOnly: true as const,
    };
    return Object.freeze({ ...base, view: makeView(base) });
  }

  function view(): PickerView {
    return state().view;
  }

  return {
    state,
    view,
    handle(values) {
      if (
        singleValue(values, "action") === SELECT_ACTION &&
        singleValue(values, "request") === requestId
      ) {
        const requested = singleValue(values, "item");
        if (
          requested !== null &&
          questions.some((question) => question.id === requested)
        ) {
          selectedId = requested;
          message = null;
        }
      }
      return view();
    },
    refresh(nextRequest) {
      const previous = questions;
      const previousSelectedIndex =
        selectedId === null
          ? -1
          : previous.findIndex((question) => question.id === selectedId);
      const oldSelected =
        previousSelectedIndex < 0 ? undefined : previous[previousSelectedIndex];
      const next = questionsFor(nextRequest);
      const nextById = new Map(next.map((question) => [question.id, question]));
      const stillSelected =
        oldSelected === undefined ? undefined : nextById.get(oldSelected.id);
      requestId = nextRequest.requestId;
      belt = nextRequest.belt;
      questions = next;
      message = null;

      if (
        stillSelected !== undefined &&
        stillSelected.kind === oldSelected?.kind &&
        stillSelected.name === oldSelected.name
      ) {
        selectedId = stillSelected.id;
        const changes: string[] = [];
        if (stillSelected.provider !== oldSelected.provider)
          changes.push(
            `moved from ${oldSelected.providerLabel} to ${stillSelected.providerLabel}`,
          );
        if (stillSelected.version !== oldSelected.version)
          changes.push(
            `version changed from ${oldSelected.version} to ${stillSelected.version}`,
          );
        if (stillSelected.trust !== oldSelected.trust)
          changes.push(
            `trust changed from ${oldSelected.trust} to ${stillSelected.trust}`,
          );
        if (
          JSON.stringify(stillSelected.flags) !==
          JSON.stringify(oldSelected.flags)
        )
          changes.push(
            `flags changed to ${stillSelected.flags.length === 0 ? "none" : stillSelected.flags.join(", ")}`,
          );
        if (changes.length > 0)
          message = `${stillSelected.kind} ${stillSelected.name} ${changes.join("; ")}.`;
      } else if (oldSelected !== undefined) {
        const oldIdentityRemains = nextById.get(oldSelected.id);
        const reason =
          oldIdentityRemains === undefined
            ? "left the outstanding questions"
            : "changed identity and left the outstanding questions";
        if (next.length === 0) {
          selectedId = null;
          message = `${oldSelected.kind} ${oldSelected.name} ${reason}; no questions remain.`;
        } else {
          const orderedIds = previous
            .slice(previousSelectedIndex + 1)
            .concat(previous.slice(0, previousSelectedIndex).reverse())
            .map((question) => question.id);
          const fallback =
            orderedIds.find((id) => nextById.has(id)) ?? next[0]?.id ?? null;
          selectedId = fallback;
          const chosen = next.find((question) => question.id === fallback);
          message = `${oldSelected.kind} ${oldSelected.name} ${reason}; moved to ${chosen?.kind} ${chosen?.name}, the next remaining question.`;
        }
      } else {
        selectedId = next[0]?.id ?? null;
      }
      return view();
    },
  };
}

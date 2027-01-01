import {
  changeContext,
  startContext,
  type ContextReport,
  type ContextState,
  type Measured,
} from "../../core/src/available-context.ts";
import {
  chooseContextSize,
  freeSpaceText,
  type ContextKey,
  type ContextSizeAnswer,
} from "../../core/src/context-size-setting.ts";
import { readContextSize } from "./context-size-view.ts";
import { el, type ActionValues, type PickerView } from "./picker-view.ts";

export type ContextAnswerEditPreviewInput = {
  readonly key: ContextKey;
  readonly report: ContextReport;
  readonly saved: ContextSizeAnswer;
  readonly values: ActionValues;
  readonly phase?: Measured["phase"];
  readonly context?: ContextState;
};

export type ContextAnswerEditEstimate = {
  readonly windowTokens: number | null;
  readonly windowLabel: string;
  readonly freeSpaceTokens: number | null;
  readonly freeSpaceLabel: string;
  readonly exceedsOccupancy: boolean;
};

export type ContextAnswerEditPreview = {
  readonly key: Readonly<ContextKey>;
  readonly saved: ContextSizeAnswer;
  readonly draftStatus: "absent" | "valid" | "invalid";
  readonly draftTokens: number | null;
  readonly draftProblem: string | null;
  readonly reportTakesPriority: boolean;
  readonly priorityReason: string | null;
  readonly before: ContextAnswerEditEstimate;
  readonly after: ContextAnswerEditEstimate | null;
  readonly announcement: string | null;
};

function copyContext(context: ContextState): ContextState {
  return {
    available: { ...context.available },
    items: context.items.map((item) => ({ ...item })),
    ...(context.measurement === undefined
      ? {}
      : {
          measurement: {
            freeSpace: context.measurement.freeSpace,
            residentItems: context.measurement.residentItems.map((item) => ({
              ...item,
            })),
          },
        }),
  };
}

function resident(item: ContextState["items"][number]): boolean {
  return item.kind !== "tool" || item.definitionInContext !== false;
}

function residentTokens(
  items: readonly ContextState["items"][number][],
): number {
  return items.reduce(
    (sum, item) => sum + (resident(item) ? item.tokens : 0),
    0,
  );
}

function estimate(
  input: ContextAnswerEditPreviewInput,
  answer: ContextSizeAnswer,
): ContextAnswerEditEstimate {
  const setting = answer.state === "set" ? answer.tokens : null;
  const phase = input.phase ?? "mid-session";
  const report = { ...input.report };
  const context =
    phase === "start"
      ? startContext({ report, userSetting: setting })
      : changeContext(
          input.context === undefined
            ? startContext({
                report: { totalWindow: null, freeSpace: null },
                userSetting: setting,
              })
            : copyContext(input.context),
          { type: "load", items: [] },
          { phase, report, userSetting: setting },
          input.context?.measurement?.residentItems,
        );
  const selected = chooseContextSize(report.totalWindow, answer);
  const windowTokens =
    context.available.basis === "free-space"
      ? (selected?.tokens ?? null)
      : context.available.tokens;
  const windowReported =
    context.available.basis === "total-window" ||
    (selected !== null && !selected.estimate);
  const freeSpaceReported = context.available.basis === "free-space";
  const windowLabel =
    windowTokens === null
      ? freeSpaceReported
        ? "Full context window: not set; agent reports free space"
        : "Full context window: not set"
      : windowReported
        ? freeSpaceReported
          ? `Full context window (agent reported): ${windowTokens} tokens (agent reports free space)`
          : `Full context window (agent reported): ${windowTokens} tokens`
        : freeSpaceReported
          ? `Full context window setting: ${windowTokens} tokens (estimate; agent reports free space)`
          : `Full context window setting: ${windowTokens} tokens (estimate)`;

  let freeSpaceTokens: number | null;
  let freeSpaceIsEstimate = context.available.estimate;
  if (context.measurement !== undefined) {
    const measuredResidents = context.measurement.residentItems;
    const measuredTokens = residentTokens(measuredResidents);
    const currentTokens = residentTokens(context.items);
    const remaining =
      context.measurement.freeSpace - (currentTokens - measuredTokens);
    freeSpaceTokens = remaining >= 0 ? remaining : null;
    freeSpaceIsEstimate = currentTokens !== measuredTokens;
  } else if (context.available.tokens !== null) {
    const used = context.items.reduce(
      (sum, item) => sum + (resident(item) ? item.tokens : 0),
      0,
    );
    const remaining = context.available.tokens - used;
    freeSpaceTokens = remaining >= 0 ? remaining : null;
    freeSpaceIsEstimate = true;
  } else {
    freeSpaceTokens = null;
  }

  return Object.freeze({
    windowTokens,
    windowLabel,
    freeSpaceTokens,
    freeSpaceLabel: freeSpaceText(freeSpaceTokens, freeSpaceIsEstimate),
    exceedsOccupancy:
      context.available.tokens !== null &&
      context.measurement === undefined &&
      context.items.reduce(
        (sum, item) => sum + (resident(item) ? item.tokens : 0),
        0,
      ) > context.available.tokens,
  });
}

function priorityReason(
  report: ContextReport,
  phase: Measured["phase"],
): string | null {
  const hasFreeSpace = phase === "mid-session" && report.freeSpace !== null;
  if (hasFreeSpace && report.totalWindow !== null) {
    return "The agent's reported free space and full context window take precedence over the saved answer, so this edit will not affect the current estimate.";
  }
  if (hasFreeSpace) {
    return "The agent's reported free space takes precedence over the saved answer, so this edit will not affect the current estimate.";
  }
  if (report.totalWindow !== null) {
    return "The agent's reported full context window takes precedence over the saved answer, so this edit will not affect the current estimate.";
  }
  return null;
}

export function previewContextAnswerEdit(
  input: ContextAnswerEditPreviewInput,
): ContextAnswerEditPreview {
  const hasDraft = Object.hasOwn(input.values, "tokens");
  const checked = hasDraft ? readContextSize(input.values) : null;
  const draftStatus =
    checked === null ? "absent" : checked.ok ? "valid" : "invalid";
  const draftTokens = checked !== null && checked.ok ? checked.tokens : null;
  const draftProblem = checked !== null && !checked.ok ? checked.message : null;
  const reason = priorityReason(input.report, input.phase ?? "mid-session");
  const before = estimate(input, input.saved);
  const after =
    draftTokens === null
      ? null
      : estimate(input, { state: "set", tokens: draftTokens });
  const announcement =
    draftProblem ??
    (after === null
      ? null
      : `Proposed full context window: ${draftTokens} tokens (estimate). ${reason ?? `Estimated free space would be ${after.freeSpaceLabel}.`}`);

  return Object.freeze({
    key: Object.freeze({ ...input.key }),
    saved: Object.freeze({ ...input.saved }),
    draftStatus,
    draftTokens,
    draftProblem,
    reportTakesPriority: reason !== null,
    priorityReason: reason,
    before,
    after,
    announcement,
  });
}

export function contextAnswerEditPreview(
  input: ContextAnswerEditPreviewInput,
): PickerView {
  const preview = previewContextAnswerEdit(input);
  const savedLabel =
    preview.saved.state === "set"
      ? `Saved answer: ${preview.saved.tokens} tokens (estimate)`
      : `Saved answer: ${preview.saved.state}`;
  return {
    title: "Context size edit preview",
    body: [
      el("p", {}, `Preview for ${preview.key.agent} and ${preview.key.model}.`),
      el("p", {}, savedLabel),
      el("p", {}, preview.before.windowLabel),
      el("p", {}, `Current ${preview.before.freeSpaceLabel}`),
      ...(preview.priorityReason === null
        ? []
        : [el("p", {}, preview.priorityReason)]),
      ...(preview.draftProblem === null
        ? []
        : [el("p", { class: "error" }, preview.draftProblem)]),
      ...(preview.after === null
        ? []
        : [
            el(
              "p",
              {},
              `Pending answer: ${preview.draftTokens} tokens (estimate; not saved)`,
            ),
            el("p", {}, `With pending answer: ${preview.after.windowLabel}`),
            el(
              "p",
              {},
              `Estimated free space with pending answer: ${preview.after.freeSpaceLabel}`,
            ),
            ...(preview.after.exceedsOccupancy
              ? [
                  el(
                    "p",
                    { class: "error" },
                    "Current occupancy exceeds this context window estimate.",
                  ),
                ]
              : []),
          ]),
    ],
    announcement: preview.announcement,
  };
}

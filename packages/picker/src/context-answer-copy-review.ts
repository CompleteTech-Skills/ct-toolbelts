import type { ContextReport } from "../../core/src/available-context.ts";
import {
  freeSpaceText,
  type ContextKey,
  type ContextSizeAnswer,
  type ContextSizeStore,
} from "../../core/src/context-size-setting.ts";
import { readContextSize } from "./context-size-view.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const USE_CONTEXT_ANSWER_DRAFT_ACTION = "use-context-answer-draft";
export const SAVE_CONTEXT_SIZE_ACTION = "save-context-size";
export const SKIP_CONTEXT_SIZE_ACTION = "skip-context-size";
export const CANCEL_CONTEXT_ANSWER_COPY_ACTION = "cancel-context-answer-copy";

const digits = /^\d+$/;
const minimum = 1_000;
const maximum = 100_000_000;

export type ContextAnswerSourceEntry = {
  readonly key: ContextKey;
  readonly answer: ContextSizeAnswer;
  readonly copyable: boolean;
  readonly label: string;
};

export type ContextAnswerCopyReviewMode =
  "reviewing" | "saved" | "skipped" | "cancelled";

export type ContextAnswerCopyReviewState = {
  readonly mode: ContextAnswerCopyReviewMode;
  readonly target: ContextKey;
  readonly report: ContextReport;
  readonly targetSaved: ContextSizeAnswer;
  readonly sources: readonly ContextAnswerSourceEntry[];
  readonly excludedMismatchCount: number;
  readonly draftValue: string;
  readonly draftSourceKey: ContextKey | null;
  readonly draftFreeSpaceLabel: string;
  readonly reportTakesPriority: boolean;
  readonly freeSpaceLabel: string;
  readonly estimate: boolean;
  readonly sameWindowInferred: false;
  readonly problem: string | null;
  readonly notice: string | null;
  readonly view: PickerView;
};

export type ContextAnswerCopyReviewOptions = {
  readonly target: ContextKey;
  readonly sourceKeys: readonly ContextKey[];
  readonly store: ContextSizeStore;
  readonly report: ContextReport;
  readonly usedTokens?: number;
};

export type ContextAnswerCopyReviewController = {
  open(): Promise<ContextAnswerCopyReviewState>;
  updateReport(report: ContextReport): Promise<ContextAnswerCopyReviewState>;
  handle(values: ActionValues): Promise<ContextAnswerCopyReviewState>;
  cancel(): Promise<ContextAnswerCopyReviewState>;
};

function isValidKey(key: ContextKey): boolean {
  return (
    typeof key?.agent === "string" &&
    key.agent.trim().length > 0 &&
    typeof key?.model === "string" &&
    key.model.trim().length > 0
  );
}

function copyKey(key: ContextKey): ContextKey {
  return Object.freeze({ agent: key.agent, model: key.model });
}

function copyReport(report: ContextReport): ContextReport {
  return Object.freeze({
    totalWindow: report.totalWindow,
    freeSpace: report.freeSpace,
  });
}

function copyAnswer(answer: ContextSizeAnswer): ContextSizeAnswer {
  return answer.state === "set"
    ? Object.freeze({ state: "set", tokens: answer.tokens })
    : Object.freeze({ state: answer.state });
}

function keyId(key: ContextKey): string {
  return JSON.stringify([key.agent, key.model]);
}

function sameKey(a: ContextKey, b: ContextKey): boolean {
  return a.agent === b.agent && a.model === b.model;
}

function singleValue(values: ActionValues, name: string): string | undefined {
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    return undefined;
  }
  if (!Object.hasOwn(values, name)) return undefined;
  const entries = values[name];
  if (!Array.isArray(entries) || entries.length !== 1) return undefined;
  return typeof entries[0] === "string" ? entries[0] : undefined;
}

function formatTokens(tokens: number): string {
  return `${tokens.toLocaleString("en-US")} tokens`;
}

function formatSourceLabel(key: ContextKey, answer: ContextSizeAnswer): string {
  if (answer.state === "set") {
    return `Agent "${key.agent}", model "${key.model}": ${formatTokens(answer.tokens)} (saved answer)`;
  }
  if (answer.state === "skipped") {
    return `Agent "${key.agent}", model "${key.model}": skipped`;
  }
  return `Agent "${key.agent}", model "${key.model}": no saved answer`;
}

function computeFreeSpace(
  capacity: number | null,
  usedTokens: number,
  estimate: boolean,
): string {
  if (capacity === null) return freeSpaceText(null, true);
  return freeSpaceText(capacity - usedTokens, estimate);
}

function parseDraftTokens(draftValue: string): number | null {
  if (!digits.test(draftValue)) return null;
  const tokens = Number(draftValue);
  if (!Number.isSafeInteger(tokens) || tokens < minimum || tokens > maximum) {
    return null;
  }
  return tokens;
}

function targetMatches(
  values: ActionValues,
  target: ContextKey,
  required: boolean,
): boolean {
  const agent = singleValue(values, "agent");
  const model = singleValue(values, "model");
  if (agent === undefined && model === undefined) return !required;
  return agent === target.agent && model === target.model;
}

/** Render the read-only comparison of other agents' answers for the same model. */
export function contextAnswerCopyComparisonNodes(
  sources: readonly ContextAnswerSourceEntry[],
  target: ContextKey,
): readonly ViewNode[] {
  const items: ViewNode[] = sources.map((source) =>
    el(
      "li",
      {},
      el("span", {}, source.label),
      source.copyable && source.answer.state === "set"
        ? actionForm(
            USE_CONTEXT_ANSWER_DRAFT_ACTION,
            {
              targetAgent: target.agent,
              targetModel: target.model,
              sourceAgent: source.key.agent,
              sourceModel: source.key.model,
              tokens: String(source.answer.tokens),
            },
            el(
              "button",
              { type: "submit" },
              `Use ${formatTokens(source.answer.tokens)} as draft`,
            ),
          )
        : el("span", {}, " (not copyable)"),
    ),
  );

  return Object.freeze([
    el(
      "section",
      { "aria-label": "Previous answers for the same model in other agents" },
      el("h2", {}, "Compare other agents for the same model"),
      el(
        "p",
        {},
        `Current target: agent "${target.agent}", model "${target.model}". Tool Belts never assumes agents share the same window for the same model.`,
      ),
      sources.length === 0
        ? el("p", {}, "No previous answers for this model in other agents.")
        : el("ul", {}, ...items),
    ),
  ]);
}

function buildView(
  target: ContextKey,
  targetSaved: ContextSizeAnswer,
  sources: readonly ContextAnswerSourceEntry[],
  draftValue: string,
  draftSourceKey: ContextKey | null,
  draftFreeSpaceLabel: string,
  freeSpaceLabel: string,
  reportTakesPriority: boolean,
  problem: string | null,
  notice: string | null,
): PickerView {
  const body: ViewNode[] = [
    el(
      "p",
      {},
      `Filling in context size for agent "${target.agent}", model "${target.model}".`,
    ),
    el("p", {}, freeSpaceLabel),
    ...(draftSourceKey === null
      ? []
      : [
          el(
            "p",
            {},
            `Draft copied from agent "${draftSourceKey.agent}", model "${draftSourceKey.model}". ${draftFreeSpaceLabel}. Save below to apply it to "${target.agent}".`,
          ),
        ]),
    ...(reportTakesPriority
      ? [
          el(
            "p",
            { role: "status" },
            "The agent reported its context window; the reported window takes priority over a draft or saved answer.",
          ),
        ]
      : []),
    ...(notice === null ? [] : [el("p", { role: "status" }, notice)]),
    ...(problem === null
      ? []
      : [
          el(
            "p",
            { id: "context-size-error", class: "error", role: "alert" },
            problem,
          ),
        ]),
    ...contextAnswerCopyComparisonNodes(sources, target),
    actionForm(
      SAVE_CONTEXT_SIZE_ACTION,
      { agent: target.agent, model: target.model },
      el("label", { for: "context-size" }, "Context size in tokens (draft)"),
      el("input", {
        id: "context-size",
        name: "tokens",
        type: "number",
        min: String(minimum),
        max: String(maximum),
        step: "1",
        inputmode: "numeric",
        value: draftValue,
        required: true,
        ...(problem === null
          ? {}
          : {
              "aria-invalid": "true",
              "aria-describedby": "context-size-error",
            }),
      }),
      el("button", { type: "submit" }, "Save"),
    ),
    actionForm(
      SKIP_CONTEXT_SIZE_ACTION,
      { agent: target.agent, model: target.model },
      el("button", { type: "submit" }, "Not sure"),
    ),
    actionForm(
      CANCEL_CONTEXT_ANSWER_COPY_ACTION,
      { agent: target.agent, model: target.model },
      el("button", { type: "submit" }, "Cancel"),
    ),
  ];

  return Object.freeze({
    title:
      targetSaved.state === "set" ? "Change context size" : "Set context size",
    body: Object.freeze(body),
    announcement: problem ?? notice,
  });
}

/**
 * Let a person consult saved context size answers for the same model in other
 * agents while filling in a missing context size. Never prefills automatically
 * and never writes to the store until the person explicitly saves or skips.
 */
export function createContextAnswerCopyReview(
  options: ContextAnswerCopyReviewOptions,
): ContextAnswerCopyReviewController {
  if (!isValidKey(options.target)) {
    throw new TypeError("target agent and model must not be blank");
  }
  const target = copyKey(options.target);
  const usedTokens =
    options.usedTokens === undefined ? 0 : Math.max(0, options.usedTokens);
  if (!Number.isFinite(usedTokens)) {
    throw new TypeError("usedTokens must be a finite number");
  }
  const store = options.store;

  const matchingSourceKeys: ContextKey[] = [];
  let excludedMismatchCount = 0;
  const seen = new Set<string>([keyId(target)]);
  for (const candidate of options.sourceKeys) {
    if (!isValidKey(candidate)) continue;
    const id = keyId(candidate);
    if (seen.has(id)) continue;
    seen.add(id);
    if (candidate.model !== target.model) {
      excludedMismatchCount += 1;
      continue;
    }
    matchingSourceKeys.push(copyKey(candidate));
  }

  let report = copyReport(options.report);
  let mode: ContextAnswerCopyReviewMode = "reviewing";
  let targetSaved: ContextSizeAnswer = Object.freeze({ state: "unasked" });
  let sources: readonly ContextAnswerSourceEntry[] = Object.freeze([]);
  let draftValue = "";
  let draftSourceKey: ContextKey | null = null;

  async function refreshFromStore(): Promise<void> {
    targetSaved = copyAnswer(await store.get(target));
    const entries: ContextAnswerSourceEntry[] = [];
    for (const sourceKey of matchingSourceKeys) {
      const answer = copyAnswer(await store.get(sourceKey));
      if (answer.state === "unasked") continue;
      entries.push(
        Object.freeze({
          key: sourceKey,
          answer,
          copyable: answer.state === "set",
          label: formatSourceLabel(sourceKey, answer),
        }),
      );
    }
    sources = Object.freeze(entries);
  }

  function snapshot(
    problem: string | null,
    notice: string | null,
  ): ContextAnswerCopyReviewState {
    const reportTakesPriority = report.totalWindow !== null;
    const effectiveCapacity = reportTakesPriority
      ? report.totalWindow
      : targetSaved.state === "set"
        ? targetSaved.tokens
        : null;
    const effectiveEstimate = !reportTakesPriority;
    const freeSpaceLabel = computeFreeSpace(
      effectiveCapacity,
      usedTokens,
      effectiveEstimate,
    );

    const draftTokens = parseDraftTokens(draftValue);
    const draftFreeSpaceLabel = computeFreeSpace(draftTokens, usedTokens, true);
    const estimate = effectiveEstimate;

    return Object.freeze({
      mode,
      target,
      report,
      targetSaved,
      sources,
      excludedMismatchCount,
      draftValue,
      draftSourceKey,
      draftFreeSpaceLabel,
      reportTakesPriority,
      freeSpaceLabel,
      estimate,
      sameWindowInferred: false as const,
      problem,
      notice,
      view: buildView(
        target,
        targetSaved,
        sources,
        draftValue,
        draftSourceKey,
        draftFreeSpaceLabel,
        freeSpaceLabel,
        reportTakesPriority,
        problem,
        notice,
      ),
    });
  }

  return {
    async open() {
      mode = "reviewing";
      draftValue = "";
      draftSourceKey = null;
      await refreshFromStore();
      return snapshot(null, null);
    },

    async updateReport(nextReport) {
      report = copyReport(nextReport);
      await refreshFromStore();
      const notice =
        report.totalWindow === null
          ? null
          : `The agent reported a context window of ${formatTokens(report.totalWindow)} during editing. The reported window takes priority over a draft or saved answer.`;
      return snapshot(null, notice);
    },

    async handle(values) {
      const action = singleValue(values, "action");
      if (action === USE_CONTEXT_ANSWER_DRAFT_ACTION) {
        const targetAgent = singleValue(values, "targetAgent");
        const targetModel = singleValue(values, "targetModel");
        if (
          (targetAgent !== undefined || targetModel !== undefined) &&
          (targetAgent !== target.agent || targetModel !== target.model)
        ) {
          return snapshot(
            "Cannot place a draft for a different target agent or model.",
            null,
          );
        }
        const sourceAgent = singleValue(values, "sourceAgent");
        const sourceModel = singleValue(values, "sourceModel");
        const expectedTokens = singleValue(values, "tokens");
        if (
          sourceAgent === undefined ||
          sourceModel === undefined ||
          sourceAgent.trim() === "" ||
          sourceModel.trim() === ""
        ) {
          return snapshot("Choose a valid source agent and model.", null);
        }
        const requested = { agent: sourceAgent, model: sourceModel };
        if (sameKey(requested, target)) {
          return snapshot(
            "Choose a previous answer from a different agent.",
            null,
          );
        }
        if (requested.model !== target.model) {
          return snapshot(
            "Only answers for the same model can be placed in this draft.",
            null,
          );
        }
        const match = matchingSourceKeys.find((item) =>
          sameKey(item, requested),
        );
        if (match === undefined) {
          return snapshot("That source answer is not available.", null);
        }
        const current = copyAnswer(await store.get(match));
        await refreshFromStore();
        if (current.state !== "set") {
          return snapshot(
            "That source answer is skipped or unset and cannot be copied.",
            null,
          );
        }
        if (
          expectedTokens !== undefined &&
          String(current.tokens) !== expectedTokens
        ) {
          return snapshot(
            "That source answer changed since it was shown. Review the updated value before placing it in the draft.",
            null,
          );
        }
        draftValue = String(current.tokens);
        draftSourceKey = match;
        mode = "reviewing";
        return snapshot(
          null,
          `Placed ${formatTokens(current.tokens)} from agent "${match.agent}" into the draft. Save to apply it to "${target.agent}".`,
        );
      }

      if (action === SAVE_CONTEXT_SIZE_ACTION) {
        if (!targetMatches(values, target, true)) {
          return snapshot(
            "Save request does not match the current agent and model.",
            null,
          );
        }
        const parsed = readContextSize(values);
        if (!parsed.ok) {
          return snapshot(parsed.message, null);
        }
        try {
          await store.set(target, parsed.tokens);
        } catch {
          return snapshot(
            `Could not save context size reliably for ${parsed.tokens} tokens. Your draft is still here.`,
            null,
          );
        }
        draftValue = "";
        draftSourceKey = null;
        mode = "saved";
        await refreshFromStore();
        return snapshot(
          null,
          `Saved ${formatTokens(parsed.tokens)} for agent "${target.agent}", model "${target.model}".`,
        );
      }

      if (action === SKIP_CONTEXT_SIZE_ACTION) {
        if (!targetMatches(values, target, true)) {
          return snapshot(
            "Skip request does not match the current agent and model.",
            null,
          );
        }
        try {
          await store.skip(target);
        } catch {
          return snapshot(
            "Could not save the skipped answer reliably. Try again.",
            null,
          );
        }
        draftValue = "";
        draftSourceKey = null;
        mode = "skipped";
        await refreshFromStore();
        return snapshot(
          null,
          `Skipped context size for agent "${target.agent}", model "${target.model}".`,
        );
      }

      if (action === CANCEL_CONTEXT_ANSWER_COPY_ACTION) {
        if (!targetMatches(values, target, false)) {
          return snapshot(
            "Cancel request does not match the current agent and model.",
            null,
          );
        }
        draftValue = "";
        draftSourceKey = null;
        mode = "cancelled";
        await refreshFromStore();
        return snapshot(
          null,
          "Cancelled without changing any saved context size.",
        );
      }

      return snapshot("Unknown action.", null);
    },

    async cancel() {
      draftValue = "";
      draftSourceKey = null;
      mode = "cancelled";
      await refreshFromStore();
      return snapshot(
        null,
        "Cancelled without changing any saved context size.",
      );
    },
  };
}

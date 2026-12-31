import {
  changeContext,
  startContext,
  type ContextItem,
  type ContextReport,
  type ContextState,
} from "../../core/src/available-context.ts";
import {
  freeSpaceText,
  type ContextKey,
  type ContextSizeAnswer,
} from "../../core/src/context-size-setting.ts";
import { readContextSize } from "./context-size-view.ts";
import { el, type ActionValues, type PickerView } from "./picker-view.ts";

export type ContextAnswerExpansionPreviewInput = {
  readonly key: ContextKey;
  readonly report: ContextReport;
  readonly saved: ContextSizeAnswer;
  readonly values: ActionValues;
  readonly skillId: string;
  readonly summaryTokens: number;
  readonly fullTokens: number;
  readonly alreadyExpanded?: boolean;
  readonly previousContext?: ContextState;
};

export type ExpansionSpaceSnapshot = {
  readonly context: ContextState;
  readonly fullWindowTokens: number | null;
  readonly fullWindowLabel: string;
  readonly freeSpaceBeforeTokens: number | null;
  readonly freeSpaceBeforeLabel: string;
  readonly freeSpaceAfterTokens: number | null;
  readonly freeSpaceAfterLabel: string;
  readonly expansionDeltaTokens: number;
  readonly exceedsAvailable: boolean;
  readonly estimate: boolean;
};

export type ContextAnswerExpansionPreview = {
  readonly key: Readonly<ContextKey>;
  readonly savedState: ContextSizeAnswer["state"];
  readonly savedTokens: number | null;
  readonly draftStatus: "absent" | "valid" | "invalid";
  readonly draftTokens: number | null;
  readonly draftProblem: string | null;
  readonly reportTakesPriority: boolean;
  readonly priorityReason: string | null;
  readonly editTakesEffect: boolean;
  readonly alreadyExpanded: boolean;
  readonly skillId: string;
  readonly summaryTokens: number;
  readonly fullTokens: number;
  readonly expansionDeltaTokens: number;
  readonly before: ExpansionSpaceSnapshot;
  readonly after: ExpansionSpaceSnapshot | null;
  readonly announcement: string | null;
};

function validateTokenSize(name: string, value: number): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a finite non-negative number`);
  }
}

function isResident(item: ContextItem): boolean {
  return item.kind !== "tool" || item.definitionInContext !== false;
}

function sumResidentTokens(items: readonly ContextItem[]): number {
  return items.reduce(
    (sum, item) => sum + (isResident(item) ? item.tokens : 0),
    0,
  );
}

function remainingOrNull(total: number, used: number): number | null {
  const remaining = total - used;
  return Number.isFinite(remaining) && remaining >= 0 ? remaining : null;
}

function copyReport(report: ContextReport): ContextReport {
  return {
    totalWindow: report.totalWindow,
    freeSpace: report.freeSpace,
  };
}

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

function fullWindowDetails(
  context: ContextState,
  report: ContextReport,
  userSetting: number | null,
): { tokens: number | null; label: string } {
  if (context.available.basis === "total-window") {
    const tokens = report.totalWindow ?? context.available.tokens;
    return {
      tokens,
      label:
        tokens === null
          ? "Full context window: not reported"
          : `Full context window (agent reported): ${tokens} tokens`,
    };
  }
  if (context.available.basis === "free-space") {
    return {
      tokens: userSetting,
      label:
        userSetting === null
          ? "Full context window: not reported"
          : `Full context window setting: ${userSetting} tokens (estimate, not active while free space is reported)`,
    };
  }
  if (context.available.basis === "user-setting") {
    return {
      tokens: context.available.tokens,
      label: `Full context window setting: ${context.available.tokens} tokens (estimate)`,
    };
  }
  return {
    tokens: null,
    label: "Full context window: not set",
  };
}

function computePriorityReason(report: ContextReport): string | null {
  if (report.freeSpace !== null && report.totalWindow !== null) {
    return "The reported free space and full context window take priority over a saved or proposed context size, so this edit would have no immediate effect.";
  }
  if (report.freeSpace !== null) {
    return "The reported free space takes priority over a saved or proposed context size, so this edit would have no immediate effect.";
  }
  if (report.totalWindow !== null) {
    return "The reported full context window takes priority over a saved or proposed context size, so this edit would have no immediate effect.";
  }
  return null;
}

function computeSnapshot(
  input: ContextAnswerExpansionPreviewInput,
  userSetting: number | null,
): ExpansionSpaceSnapshot {
  const report = copyReport(input.report);
  const baseContext =
    input.previousContext === undefined
      ? startContext({ report, userSetting })
      : copyContext(input.previousContext);

  const existingItem = baseContext.items.find(
    (item) => item.id === input.skillId,
  );
  const currentTokens =
    input.alreadyExpanded === true
      ? Math.max(existingItem?.tokens ?? 0, input.fullTokens)
      : (existingItem?.tokens ?? input.summaryTokens);
  const isAlreadyExpanded =
    input.alreadyExpanded === true || currentTokens >= input.fullTokens;
  const targetTokens = Math.max(currentTokens, input.fullTokens);
  const expansionDeltaTokens = isAlreadyExpanded
    ? 0
    : Math.max(0, targetTokens - currentTokens);

  // When a fresh free-space-only report is supplied without a prior measurement,
  // treat the skill's current size as already reflected in the reported free space
  // so only the expansion delta is subtracted after expansion.
  const freshFreeSpaceSnapshot =
    input.previousContext === undefined && report.freeSpace !== null
      ? [{ id: input.skillId, kind: "skill" as const, tokens: currentTokens }]
      : input.previousContext?.measurement?.residentItems;

  const measured = {
    phase: "mid-session" as const,
    report,
    userSetting,
  };

  let preContext: ContextState;
  if (existingItem === undefined) {
    preContext = changeContext(
      baseContext,
      {
        type: "load",
        items: [{ id: input.skillId, kind: "skill", tokens: currentTokens }],
      },
      measured,
      freshFreeSpaceSnapshot,
    );
  } else if (isAlreadyExpanded && existingItem.tokens < input.fullTokens) {
    preContext = changeContext(
      baseContext,
      {
        type: "expand",
        items: [{ id: input.skillId, kind: "skill", tokens: input.fullTokens }],
      },
      measured,
      freshFreeSpaceSnapshot,
    );
  } else {
    preContext = changeContext(
      baseContext,
      { type: "load", items: [] },
      measured,
      freshFreeSpaceSnapshot,
    );
  }

  const postContext = changeContext(
    preContext,
    {
      type: "expand",
      items: [{ id: input.skillId, kind: "skill", tokens: targetTokens }],
    },
    measured,
    preContext.measurement?.residentItems ?? freshFreeSpaceSnapshot,
  );

  const fullWindow = fullWindowDetails(postContext, report, userSetting);

  let freeSpaceBeforeTokens: number | null;
  let freeSpaceAfterTokens: number | null;
  let beforeEstimate: boolean;
  let afterEstimate: boolean;
  let exceedsAvailable = false;

  if (postContext.measurement !== undefined) {
    const measuredSkill = postContext.measurement.residentItems.find(
      (item) => item.id === input.skillId,
    );
    const measuredSkillTokens = measuredSkill?.tokens ?? 0;
    const deltaBefore = Math.max(0, currentTokens - measuredSkillTokens);
    const deltaAfter = Math.max(0, targetTokens - measuredSkillTokens);

    freeSpaceBeforeTokens = remainingOrNull(
      postContext.measurement.freeSpace,
      deltaBefore,
    );
    freeSpaceAfterTokens = remainingOrNull(
      postContext.measurement.freeSpace,
      deltaAfter,
    );
    beforeEstimate = deltaBefore > 0;
    afterEstimate = true;
    exceedsAvailable = freeSpaceAfterTokens === null;
  } else if (postContext.available.tokens !== null) {
    const countedBefore = sumResidentTokens(preContext.items);
    const countedAfter = sumResidentTokens(postContext.items);
    freeSpaceBeforeTokens = remainingOrNull(
      postContext.available.tokens,
      countedBefore,
    );
    freeSpaceAfterTokens = remainingOrNull(
      postContext.available.tokens,
      countedAfter,
    );
    beforeEstimate = true;
    afterEstimate = true;
    exceedsAvailable = freeSpaceAfterTokens === null;
  } else {
    freeSpaceBeforeTokens = null;
    freeSpaceAfterTokens = null;
    beforeEstimate = true;
    afterEstimate = true;
  }

  return Object.freeze({
    context: postContext,
    fullWindowTokens: fullWindow.tokens,
    fullWindowLabel: fullWindow.label,
    freeSpaceBeforeTokens,
    freeSpaceBeforeLabel: freeSpaceText(freeSpaceBeforeTokens, beforeEstimate),
    freeSpaceAfterTokens,
    freeSpaceAfterLabel: freeSpaceText(freeSpaceAfterTokens, afterEstimate),
    expansionDeltaTokens,
    exceedsAvailable,
    estimate: beforeEstimate || afterEstimate || postContext.available.estimate,
  });
}

/**
 * Pure, read-only preview of how expanding a skill affects estimated space
 * before and after a proposed context-size edit.
 *
 * Uses `readContextSize`, `startContext`, and `changeContext` without writing
 * settings, calling adapters, or mutating inputs.
 */
export function previewContextAnswerExpansion(
  input: ContextAnswerExpansionPreviewInput,
): ContextAnswerExpansionPreview {
  validateTokenSize("summaryTokens", input.summaryTokens);
  validateTokenSize("fullTokens", input.fullTokens);
  if (input.skillId.trim() === "") {
    throw new TypeError("skillId must not be blank");
  }

  const key = Object.freeze({
    agent: input.key.agent,
    model: input.key.model,
  });
  const savedState = input.saved.state;
  const savedTokens = input.saved.state === "set" ? input.saved.tokens : null;

  const hasDraft = Object.hasOwn(input.values, "tokens");
  const checked = hasDraft ? readContextSize(input.values) : null;
  const draftStatus: ContextAnswerExpansionPreview["draftStatus"] =
    checked === null ? "absent" : checked.ok ? "valid" : "invalid";
  const draftTokens = checked !== null && checked.ok ? checked.tokens : null;
  const draftProblem = checked !== null && !checked.ok ? checked.message : null;

  const priorityReason = computePriorityReason(input.report);
  const reportTakesPriority = priorityReason !== null;
  const editTakesEffect = draftStatus === "valid" && !reportTakesPriority;

  const before = computeSnapshot(input, savedTokens);
  const after =
    draftStatus === "valid" && draftTokens !== null
      ? computeSnapshot(input, draftTokens)
      : null;

  const existingItem = input.previousContext?.items.find(
    (item) => item.id === input.skillId,
  );
  const alreadyExpanded =
    input.alreadyExpanded === true ||
    (existingItem !== undefined && existingItem.tokens >= input.fullTokens);

  let announcement: string | null = null;
  if (draftProblem !== null) {
    announcement = draftProblem;
  } else if (after !== null) {
    announcement = [
      `Proposed full context window: ${draftTokens} tokens`,
      priorityReason,
      `Estimated free space after expansion: ${after.freeSpaceAfterLabel}`,
    ]
      .filter((part): part is string => part !== null)
      .join(". ");
  }

  return Object.freeze({
    key,
    savedState,
    savedTokens,
    draftStatus,
    draftTokens,
    draftProblem,
    reportTakesPriority,
    priorityReason,
    editTakesEffect,
    alreadyExpanded,
    skillId: input.skillId,
    summaryTokens: input.summaryTokens,
    fullTokens: input.fullTokens,
    expansionDeltaTokens: before.expansionDeltaTokens,
    before,
    after,
    announcement,
  });
}

function snapshotNodes(heading: string, snapshot: ExpansionSpaceSnapshot) {
  return el(
    "section",
    { "aria-label": heading },
    el("h2", {}, heading),
    el("p", {}, snapshot.fullWindowLabel),
    el("p", {}, `Before expansion: ${snapshot.freeSpaceBeforeLabel}`),
    el(
      "p",
      {},
      snapshot.expansionDeltaTokens === 0
        ? `After expansion (already expanded, 0 additional tokens): ${snapshot.freeSpaceAfterLabel}`
        : `After expansion (+${snapshot.expansionDeltaTokens} tokens): ${snapshot.freeSpaceAfterLabel}`,
    ),
    ...(snapshot.exceedsAvailable
      ? [
          el(
            "p",
            { class: "error" },
            "Expanding this skill exceeds the available space estimate.",
          ),
        ]
      : []),
  );
}

/**
 * Renders a read-only `PickerView` showing how a skill's expansion affects
 * estimated space before and after a draft context-size edit.
 */
export function contextAnswerExpansionPreview(
  input: ContextAnswerExpansionPreviewInput,
): PickerView {
  const preview = previewContextAnswerExpansion(input);

  const expansionSummary = preview.alreadyExpanded
    ? `Skill ${preview.skillId} is already expanded (${preview.fullTokens} tokens; 0 additional tokens).`
    : `Skill ${preview.skillId}: summary ${preview.summaryTokens} tokens, full instructions ${preview.fullTokens} tokens (+${preview.expansionDeltaTokens} tokens on expansion).`;

  const body = [
    el("p", {}, `Preview for ${preview.key.agent} and ${preview.key.model}.`),
    el("p", {}, expansionSummary),
    ...(preview.priorityReason === null
      ? []
      : [el("p", {}, preview.priorityReason)]),
    snapshotNodes("Before edit", preview.before),
    ...(preview.draftProblem !== null
      ? [el("p", { class: "error" }, preview.draftProblem)]
      : []),
    ...(preview.after !== null
      ? [
          el(
            "p",
            {},
            `Proposed full context window: ${preview.draftTokens} tokens`,
          ),
          snapshotNodes("After edit", preview.after),
        ]
      : []),
  ];

  return {
    title: "Context size expansion preview",
    body,
    announcement: preview.announcement,
  };
}

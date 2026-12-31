import type {
  LoadItem,
  LoadScore,
  LoadScoreInput,
} from "../../core/src/load-score.ts";
import {
  DEFAULT_SCORE_SETTINGS,
  scoreWithSettings,
  type ScoreSettings,
} from "../../core/src/score-settings.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import {
  describeScore,
  scoreWarningText,
  type DescribeScoreOptions,
  type ScoreWarning,
} from "./score-warning.ts";

export type WarningRetainedFloorInput = {
  readonly input: Omit<LoadScoreInput, "multiplier">;
  readonly options: DescribeScoreOptions;
  readonly settings?: ScoreSettings;
};

export type RetainedFloorStatus =
  "unknown" | "retained-warning" | "clears-optimistically" | "good";

export type WarningRetainedFloorComparison = {
  readonly status: RetainedFloorStatus;
  readonly currentScore: LoadScore;
  readonly projectedScore: LoadScore;
  readonly currentWarning: ScoreWarning;
  readonly projectedWarning: ScoreWarning;
  readonly removableItemCount: number;
  readonly retainedItemCount: number;
  readonly retainedTokens: number;
  readonly confirm: ScoreWarning["confirm"];
  readonly assumption: string;
  readonly explanation: string;
  readonly view: PickerView;
};

const OPTIMISTIC_ASSUMPTION =
  "Optimistic assumption: this projection assumes all removed active items actually leave context, while preserving measured capacity and previously retained text. It does not guarantee that unloading will produce this result.";

function itemWasPresent(item: LoadItem): boolean {
  return Boolean(
    item.inContext !== false &&
    (item.loaded || item.resident || item.inContext) &&
    !(item.kind === "tool" && item.definitionInContext === false),
  );
}

function projectItemAfterActiveRemoval(item: LoadItem): LoadItem {
  if (!item.loaded) {
    return { ...item };
  }
  const projected: LoadItem = {
    ...item,
    loaded: false,
    inContext: false,
  };
  if (
    item.resident &&
    item.residentTokens === undefined &&
    itemWasPresent(item)
  ) {
    projected.residentTokens = item.tokens;
  }
  return projected;
}

function itemNoun(count: number): string {
  return count === 1 ? "item" : "items";
}

function resolveStatus(
  current: ScoreWarning,
  projected: ScoreWarning,
): RetainedFloorStatus {
  if (current.level === null || projected.level === null) {
    return "unknown";
  }
  if (projected.level !== "good") {
    return "retained-warning";
  }
  if (current.level !== "good") {
    return "clears-optimistically";
  }
  return "good";
}

function buildExplanation(
  status: RetainedFloorStatus,
  current: ScoreWarning,
  projected: ScoreWarning,
  removableItemCount: number,
): string {
  switch (status) {
    case "unknown":
      return "Context capacity is unknown, so neither the current load nor the retained-only floor can be scored.";
    case "retained-warning":
      if (removableItemCount === 0) {
        return `No active items remain to remove. The ${projected.label} (${projected.score}) comes solely from already retained text.`;
      }
      if (current.level === projected.level) {
        return `Even if all ${removableItemCount} active ${itemNoun(removableItemCount)} were removed, already retained text would still leave ${projected.label} (${projected.score}).`;
      }
      return `Even if all ${removableItemCount} active ${itemNoun(removableItemCount)} were removed, the warning would drop from ${current.label} (${current.score}) to ${projected.label} (${projected.score}) because of already retained text.`;
    case "clears-optimistically":
      return `Under the optimistic assumption that removing all ${removableItemCount} active ${itemNoun(removableItemCount)} frees their text from context, the score would drop from ${current.label} (${current.score}) to ${projected.label} (${projected.score}). This result is not guaranteed.`;
    case "good":
      return `Both the current load (${current.score}) and the optimistic retained-only projection (${projected.score}) are Good.`;
  }
}

function confirmationNote(confirm: ScoreWarning["confirm"]): string {
  switch (confirm) {
    case "click":
      return "Current confirmation requirement remains authoritative: a confirmation click is still required before loading. This comparison does not unload items or grant confirmation.";
    case "waiting":
      return "Current confirmation requirement remains authoritative: waiting for a person to confirm before loading. This comparison does not unload items or grant confirmation.";
    case "none":
      return "Current confirmation requirement remains authoritative: no confirmation click is currently required. This comparison is read-only and does not unload items or grant confirmation.";
  }
}

function scoreSection(
  title: string,
  warning: ScoreWarning,
  extraLines: readonly string[] = [],
): ViewNode {
  const children: ViewNode[] = [
    el("h2", {}, title),
    el(
      "p",
      {},
      el("strong", {}, `${warning.symbol} ${warning.label}: ${warning.score}`),
    ),
  ];
  if (warning.message !== null) children.push(el("p", {}, warning.message));
  if (warning.note !== null) children.push(el("p", {}, warning.note));
  for (const line of extraLines) children.push(el("p", {}, line));
  return el("section", { "aria-label": title }, ...children);
}

export function compareWarningWithRetainedFloor(
  request: WarningRetainedFloorInput,
): WarningRetainedFloorComparison {
  const settings = request.settings ?? DEFAULT_SCORE_SETTINGS;
  const currentScore = scoreWithSettings(request.input, settings);
  const projectedInput: Omit<LoadScoreInput, "multiplier"> = {
    ...request.input,
    items: request.input.items.map(projectItemAfterActiveRemoval),
  };
  const projectedScore = scoreWithSettings(projectedInput, settings);

  const currentWarning = describeScore(currentScore, request.options);
  const projectedWarning = describeScore(projectedScore, request.options);
  const removableItemCount = request.input.items.filter(
    (item) => item.loaded && itemWasPresent(item),
  ).length;
  const status = resolveStatus(currentWarning, projectedWarning);
  const explanation = buildExplanation(
    status,
    currentWarning,
    projectedWarning,
    removableItemCount,
  );
  const confirmText = confirmationNote(currentWarning.confirm);

  const body: ViewNode[] = [
    el(
      "p",
      {},
      el(
        "strong",
        {},
        `Current load warning: ${scoreWarningText(currentWarning)}`,
      ),
    ),
    scoreSection("Present warning", currentWarning),
    scoreSection(
      "Optimistic projection (active items removed)",
      projectedWarning,
      [OPTIMISTIC_ASSUMPTION],
    ),
    el("p", {}, explanation),
    el("p", {}, confirmText),
  ];

  const view: PickerView = {
    title: "Retained load comparison",
    body,
    announcement: `${scoreWarningText(currentWarning)} ${explanation}`,
  };

  return Object.freeze({
    status,
    currentScore: Object.freeze(currentScore),
    projectedScore: Object.freeze(projectedScore),
    currentWarning: Object.freeze(currentWarning),
    projectedWarning: Object.freeze(projectedWarning),
    removableItemCount,
    retainedItemCount: projectedScore.itemCount,
    retainedTokens: projectedScore.tokensUsed,
    confirm: currentWarning.confirm,
    assumption: OPTIMISTIC_ASSUMPTION,
    explanation,
    view,
  });
}

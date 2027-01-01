import {
  calculateLoadScore,
  type LoadItem,
  type LoadScore,
  type LoadScoreLevel,
} from "../../core/src/load-score.ts";
import type { ContextKey } from "../../core/src/context-size-setting.ts";
import { el, type ViewNode } from "./picker-view.ts";

export type ContextAnswerCrossModelImpactInput = {
  readonly current: {
    readonly key: ContextKey;
    readonly savedWindow: number;
    /** An agent's session-start report takes precedence when present. */
    readonly reportedWindow?: number | null;
  };
  readonly reference: {
    readonly key: ContextKey;
    readonly savedWindow: number | null;
  };
  /** The same item snapshot is scored against both model windows. */
  readonly items: readonly Pick<LoadItem, "kind" | "tokens">[];
};

export type ContextAnswerCrossModelScore = {
  readonly key: Readonly<ContextKey>;
  readonly window: number;
  readonly windowSource: "saved-answer" | "agent-reported";
  readonly estimate: true;
  readonly score: LoadScore;
  readonly level: LoadScoreLevel;
  readonly label: string;
};

export type ContextAnswerCrossModelImpact = {
  readonly available: boolean;
  readonly current: ContextAnswerCrossModelScore;
  readonly reference: ContextAnswerCrossModelScore | null;
  readonly activeSavedWindow: number;
  readonly levelChange: string;
  readonly headline: string;
  readonly details: readonly string[];
  readonly nodes: readonly ViewNode[];
};

const labels: Record<LoadScoreLevel, string> = {
  good: "Good",
  warning: "Warning",
  "slow-down": "Slow down",
  "strong-warning": "Strong warning",
};

function formatTokens(tokens: number): string {
  return `${tokens} tokens`;
}

function scoreModel(
  key: ContextKey,
  window: number,
  windowSource: ContextAnswerCrossModelScore["windowSource"],
  items: ContextAnswerCrossModelImpactInput["items"],
): ContextAnswerCrossModelScore {
  const score = calculateLoadScore({
    totalContext: window,
    items: items.map((item) => ({ ...item, loaded: true })),
  });
  if (score.level === null) {
    throw new RangeError("model context window must be greater than zero");
  }
  return Object.freeze({
    key: Object.freeze({ agent: key.agent, model: key.model }),
    window,
    windowSource,
    estimate: true,
    score,
    level: score.level,
    label: labels[score.level],
  });
}

/** Compare one active model's saved window with a supplied reference, read-only. */
export function explainContextAnswerCrossModelImpact(
  input: ContextAnswerCrossModelImpactInput,
): ContextAnswerCrossModelImpact {
  const current = scoreModel(
    input.current.key,
    input.current.reportedWindow ?? input.current.savedWindow,
    input.current.reportedWindow == null ? "saved-answer" : "agent-reported",
    input.items,
  );
  const reference =
    input.reference.savedWindow === null
      ? null
      : scoreModel(
          input.reference.key,
          input.reference.savedWindow,
          "saved-answer",
          input.items,
        );
  const levelChange =
    reference === null
      ? "Reference impact is unavailable because no reference window was supplied."
      : current.level === reference.level
        ? `Warning level stays ${current.label} for both models.`
        : `Warning level changes from ${current.label} for ${current.key.model} to ${reference.label} for ${reference.key.model}.`;
  const headline =
    reference === null
      ? `Cross-model comparison unavailable; ${current.key.agent} / ${current.key.model} remains active.`
      : `Compare ${current.key.agent} / ${current.key.model} with ${reference.key.agent} / ${reference.key.model}: ${levelChange}`;
  const details = [
    `${current.key.agent} / ${current.key.model}: ${formatTokens(current.window)} ${current.windowSource === "agent-reported" ? "(agent reported; takes precedence)" : "(saved answer, estimate)"}; score ${current.score.display}, ${current.label}.`,
    ...(reference === null
      ? [
          `${input.reference.key.agent} / ${input.reference.key.model}: reference window unavailable.`,
        ]
      : [
          `${reference.key.agent} / ${reference.key.model}: ${formatTokens(reference.window)} (saved answer, estimate); score ${reference.score.display}, ${reference.label}.`,
          levelChange,
        ]),
    `Both scores use the same ${input.items.length} items and token estimates.`,
    `The active saved answer remains ${formatTokens(input.current.savedWindow)} for ${input.current.key.agent} / ${input.current.key.model}; this comparison does not copy settings.`,
  ];
  const nodes = Object.freeze([
    el(
      "section",
      {
        "aria-label": "Cross-model context window impact",
        "data-comparison-available": String(reference !== null),
      },
      el("p", {}, el("strong", {}, headline)),
      ...details.map((line) => el("p", {}, line)),
    ),
  ]);
  return Object.freeze({
    available: reference !== null,
    current,
    reference,
    activeSavedWindow: input.current.savedWindow,
    levelChange,
    headline,
    details: Object.freeze(details),
    nodes,
  });
}

import {
  calculateResidentTokenTotal,
  type LoadScore,
  type LoadScoreInput,
} from "../../core/src/load-score.ts";
import { actionForm, el, type PickerView } from "./picker-view.ts";
import type { ScoreWarning } from "./score-warning.ts";

export type WarningCapacityExplanationInput = {
  readonly warning: ScoreWarning;
  readonly score: LoadScore;
  readonly input: LoadScoreInput;
  /** Adjustment passed to calculateLoadScore for a synthetic listing. */
  readonly itemCountAdjustment?: -1 | 0;
  readonly usageEstimate?: boolean;
  readonly contextEstimate?: boolean;
  readonly expanded?: boolean;
};

export type WarningCapacityExplanation = {
  readonly warning: ScoreWarning;
  readonly explanation: string;
  readonly expanded: boolean;
  readonly view: PickerView;
};

export type WarningCapacityExplanationAction = "expand" | "return";

function formatTokens(value: number): string {
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(
    value,
  );
}

function explanationText(input: WarningCapacityExplanationInput): string {
  const lines = [
    `Counted items: ${formatTokens(input.score.itemCount)}.`,
    `Counted tokens: ${formatTokens(input.score.tokensUsed)}.`,
  ];

  if (input.input.freeContext !== undefined) {
    const resident = calculateResidentTokenTotal(
      input.input,
      input.itemCountAdjustment,
    );
    const capacity =
      input.score.contextCapacity ?? input.input.freeContext + resident;
    lines.push(
      `Available context: ${formatTokens(input.input.freeContext)} free tokens + ${formatTokens(resident)} measured resident tokens = ${formatTokens(capacity)} tokens.`,
    );
  } else if (input.input.totalContext !== undefined) {
    lines.push(
      `Starting context window: ${formatTokens(input.input.totalContext)} tokens.`,
    );
  } else {
    lines.push(
      "Context capacity: unavailable; percentage used and capacity-based score are unavailable.",
    );
  }

  const estimates: string[] = [];
  if (input.usageEstimate) estimates.push("item sizes are estimates");
  if (input.contextEstimate) estimates.push("context capacity is an estimate");
  if (estimates.length > 0) lines.push(`Estimate: ${estimates.join("; ")}.`);
  return lines.join(" ");
}

function buildView(
  warning: ScoreWarning,
  explanation: string,
  expanded: boolean,
): PickerView {
  const action = expanded ? "return" : "expand";
  const label = expanded
    ? "Hide context explanation"
    : "Show how available context was calculated";
  const body = [
    el(
      "p",
      { "aria-label": `${warning.label}, score ${warning.score}` },
      `${warning.symbol} ${warning.label} ${warning.score}`,
    ),
    ...(warning.message === null ? [] : [el("p", {}, warning.message)]),
    ...(warning.note === null ? [] : [el("p", {}, warning.note)]),
    ...(warning.confirm === "click"
      ? [el("p", {}, "Confirm before loading.")]
      : warning.confirm === "waiting"
        ? [el("p", {}, "Waiting for a person to confirm; loading is paused.")]
        : []),
    actionForm(
      "warning-capacity-explanation",
      { state: action },
      el(
        "button",
        { type: "submit", "aria-expanded": String(expanded) },
        label,
      ),
    ),
    ...(expanded
      ? [
          el(
            "section",
            { "aria-label": "Context explanation" },
            el("p", {}, explanation),
          ),
        ]
      : []),
  ];
  return {
    title: "Load score",
    body,
    announcement: expanded
      ? `Context explanation shown. ${explanation}`
      : "Context explanation hidden.",
  };
}

export function createWarningCapacityExplanation(
  input: WarningCapacityExplanationInput,
): WarningCapacityExplanation {
  const explanation = explanationText(input);
  const expanded = input.expanded === true;
  return {
    warning: Object.freeze({ ...input.warning }),
    explanation,
    expanded,
    view: buildView(input.warning, explanation, expanded),
  };
}

export function toggleWarningCapacityExplanation(
  current: WarningCapacityExplanation,
  action: WarningCapacityExplanationAction,
): WarningCapacityExplanation {
  const expanded = action === "expand";
  return {
    warning: current.warning,
    explanation: current.explanation,
    expanded,
    view: buildView(current.warning, current.explanation, expanded),
  };
}

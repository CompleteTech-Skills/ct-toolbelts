import type { LoadScore, LoadScoreLevel } from "../../core/src/load-score.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import type { ScoreWarning } from "./score-warning.ts";

export type WarningCountVersusSpaceOptions = {
  /** Multiplier used when computing the LoadScore; defaults to 5. */
  readonly multiplier?: number;
  /** Optional estimate label supplied by the caller, preserved verbatim. */
  readonly estimateLabel?: string | null;
  /** Whether to include the count-versus-space explanation in text and view. */
  readonly includeExplanation?: boolean;
};

export type WarningCountVersusSpace = {
  readonly score: LoadScore;
  readonly warning: ScoreWarning;
  readonly multiplier: number;
  readonly headline: string;
  readonly itemCountContribution: number;
  /** Null if the contribution is unavailable or outside the number range. */
  readonly spaceContribution: number | null;
  /** Null if the percentage is unavailable, even if the score is finite. */
  readonly percentUsed: number | null;
  readonly estimateLabel: string | null;
  readonly includeExplanation: boolean;
  readonly explanation: string;
  readonly explanationLines: readonly string[];
  readonly text: string;
  readonly view: PickerView;
};

const DEFAULT_MULTIPLIER = 5;

const levelLabels: Record<LoadScoreLevel, string> = {
  good: "Good",
  warning: "Warning",
  "slow-down": "Slow down",
  "strong-warning": "Strong warning",
};

const levelSymbols: Record<LoadScoreLevel, string> = {
  good: "+",
  warning: "!",
  "slow-down": ">",
  "strong-warning": "!!",
};

const numberFormat = new Intl.NumberFormat("en-US", {
  maximumSignificantDigits: 17,
});

function validateMultiplier(value: number | undefined): number {
  const multiplier = value ?? DEFAULT_MULTIPLIER;
  if (!Number.isFinite(multiplier) || multiplier < 0) {
    throw new RangeError("multiplier must be a finite non-negative number");
  }
  return multiplier;
}

function formatNumber(value: number): string {
  // Keep scientific notation for extreme inputs and group ordinary numbers.
  const decimal = String(value);
  return decimal.includes("e") ? decimal : numberFormat.format(value);
}

function formatCalculated(value: number, compareWith?: number): string {
  const rounded = Number(value.toPrecision(8));
  // Never round a difference away or make equal contributions look different.
  if (rounded === value || rounded === compareWith || value === compareWith) {
    return formatNumber(value);
  }
  return `about ${formatNumber(rounded)}`;
}

function formatHeadline(score: LoadScore): string {
  if (score.level === null) {
    return `? Unknown: ${score.display}`;
  }
  return `${levelSymbols[score.level]} ${levelLabels[score.level]}: ${score.display}`;
}

function confirmationLine(confirm: ScoreWarning["confirm"]): string | null {
  if (confirm === "click") {
    return "Confirm before loading.";
  }
  if (confirm === "waiting") {
    return "Waiting for a person to confirm; loading is paused.";
  }
  return null;
}

type SpaceBreakdown = Pick<
  WarningCountVersusSpace,
  "percentUsed" | "spaceContribution"
>;

function computeSpaceBreakdown(
  score: LoadScore,
  multiplier: number,
  itemCountContribution: number,
): SpaceBreakdown {
  const { contextCapacity, rawScore } = score;
  if (
    score.percentUsed === null ||
    contextCapacity === null ||
    contextCapacity === 0
  ) {
    return { percentUsed: null, spaceContribution: null };
  }
  if (score.percentUsed === 0 && score.tokensUsed > 0) {
    // The percentage underflowed. Scale the tiny token total before dividing.
    return {
      percentUsed: null,
      spaceContribution: (score.tokensUsed * multiplier * 50) / contextCapacity,
    };
  }
  const percentUsed = Number.isFinite(score.percentUsed)
    ? score.percentUsed
    : null;
  if (multiplier === 0) return { percentUsed, spaceContribution: 0 };

  // Core can still compute a finite score when the percentage or product
  // overflows. Only subtract in that case, to preserve small contributions.
  const scaled = multiplier * score.percentUsed;
  if (!Number.isFinite(scaled)) {
    return {
      percentUsed,
      spaceContribution:
        rawScore !== null && Number.isFinite(rawScore)
          ? rawScore - itemCountContribution
          : null,
    };
  }

  const contribution = scaled / 2;
  // Division and scaling can move an exact tie a few floating-point steps.
  const tolerance = 4 * Number.EPSILON * itemCountContribution;
  const spaceContribution =
    Math.abs(contribution - itemCountContribution) <= tolerance
      ? itemCountContribution
      : contribution;
  return { percentUsed, spaceContribution };
}

function buildExplanationLines(
  score: LoadScore,
  multiplier: number,
  itemCountContribution: number,
  { percentUsed, spaceContribution }: SpaceBreakdown,
  estimateLabel: string | null,
): string[] {
  const lines: string[] = [
    `Item count: ${formatNumber(score.itemCount)} (contribution: ${formatNumber(itemCountContribution)}).`,
    `Occupied tokens: ${formatNumber(score.tokensUsed)}.`,
  ];

  if (score.contextCapacity === null) {
    lines.push("Available capacity: unknown.");
    lines.push("Space contribution: unavailable because capacity is unknown.");
  } else if (score.contextCapacity === 0) {
    lines.push("Available capacity: 0 tokens (no space remains).");
    lines.push(
      "Space contribution: unavailable because no context space remains.",
    );
  } else {
    lines.push(
      `Available capacity: ${formatNumber(score.contextCapacity)} tokens.`,
    );
    const usage =
      percentUsed === null
        ? "percentage unavailable"
        : `${formatCalculated(percentUsed)}% of capacity`;
    const contribution =
      spaceContribution === null
        ? "unavailable"
        : formatCalculated(spaceContribution, itemCountContribution);
    lines.push(
      `Occupied space: ${usage} with multiplier ${formatNumber(multiplier)} (contribution: ${contribution}).`,
    );
    if (spaceContribution !== null) {
      if (itemCountContribution > spaceContribution) {
        lines.push("More of the score comes from item count.");
      } else if (spaceContribution > itemCountContribution) {
        lines.push("More of the score comes from occupied space.");
      } else {
        lines.push("Item count and occupied space contribute equally.");
      }
    }
  }

  if (estimateLabel !== null) {
    lines.push(estimateLabel);
  }

  return lines;
}

function buildView(
  headline: string,
  score: LoadScore,
  warning: ScoreWarning,
  includeExplanation: boolean,
  explanationLines: readonly string[],
): PickerView {
  const label = score.level === null ? "Unknown" : levelLabels[score.level];
  const confirmText = confirmationLine(warning.confirm);

  const body: ViewNode[] = [
    el(
      "p",
      { "aria-label": `${label}, score ${score.display}` },
      el("strong", {}, headline),
    ),
    ...(warning.message === null ? [] : [el("p", {}, warning.message)]),
    ...(warning.note === null ? [] : [el("p", {}, warning.note)]),
    ...(confirmText === null ? [] : [el("p", {}, confirmText)]),
    ...(includeExplanation
      ? [
          el(
            "section",
            { "aria-label": "Score contribution explanation" },
            ...explanationLines.map((line) => el("p", {}, line)),
          ),
        ]
      : []),
  ];

  const announcementParts = [
    headline,
    warning.message,
    warning.note,
    confirmText,
  ].filter((part): part is string => part !== null);

  return {
    title: "Load score",
    body,
    announcement: announcementParts.join(" "),
  };
}

/**
 * Add an optional plain-text explanation of item count versus occupied space
 * contributions alongside an existing LoadScore and ScoreWarning without
 * altering the warning's approval flow.
 */
export function explainWarningCountVersusSpace(
  score: LoadScore,
  warning: ScoreWarning,
  options: WarningCountVersusSpaceOptions = {},
): WarningCountVersusSpace {
  const multiplier = validateMultiplier(options.multiplier);
  const frozenScore: LoadScore = Object.freeze({ ...score });
  const frozenWarning: ScoreWarning = Object.freeze({ ...warning });
  const estimateLabel =
    options.estimateLabel === undefined || options.estimateLabel === null
      ? null
      : options.estimateLabel;
  const includeExplanation = options.includeExplanation === true;

  const itemCountContribution = frozenScore.itemCount / 2;
  const space = computeSpaceBreakdown(
    frozenScore,
    multiplier,
    itemCountContribution,
  );
  const headline = formatHeadline(frozenScore);
  const explanationLines = Object.freeze(
    buildExplanationLines(
      frozenScore,
      multiplier,
      itemCountContribution,
      space,
      estimateLabel,
    ),
  );
  const explanation = explanationLines.join(" ");
  const confirmText = confirmationLine(frozenWarning.confirm);

  const textParts = [
    headline,
    frozenWarning.message,
    frozenWarning.note,
    confirmText,
    includeExplanation ? explanation : null,
  ].filter((part): part is string => part !== null);

  return {
    score: frozenScore,
    warning: frozenWarning,
    multiplier,
    headline,
    itemCountContribution,
    ...space,
    estimateLabel,
    includeExplanation,
    explanation,
    explanationLines,
    text: textParts.join("\n"),
    view: buildView(
      headline,
      frozenScore,
      frozenWarning,
      includeExplanation,
      explanationLines,
    ),
  };
}

import {
  calculateLoadScore,
  exactLoadScoreRaw,
  type LoadScore,
  type LoadScoreInput,
  type LoadScoreLevel,
} from "../../core/src/load-score.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import type { ScoreWarning } from "./score-warning.ts";

export type WarningCountVersusSpaceOptions = {
  /** Original load used to compute the score, before its totals were rounded. */
  readonly input?: LoadScoreInput;
  /** Adjustment passed to calculateLoadScore with input, e.g. -1 for a synthetic listing. */
  readonly itemCountAdjustment?: -1 | 0;
  /** Must agree with input.multiplier if supplied. Defaults to that value or 5. */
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
  /** Estimated from rounded totals without input. Null if unavailable or out of range. */
  readonly spaceContribution: number | null;
  /** Percentage used in the explanation. May differ from score.percentUsed or be unavailable. */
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
  // Subnormal results may have lost significant digits before formatting.
  if (value > 0 && value < 2 ** -1022) return `about ${formatNumber(value)}`;
  const rounded = Number(value.toPrecision(8));
  // Never round a difference away or make equal contributions look different.
  if (
    rounded === value ||
    (compareWith !== undefined &&
      Math.sign(rounded - compareWith) !== Math.sign(value - compareWith))
  ) {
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
> & {
  leader: "item count" | "occupied space" | "tie" | null;
  estimated?: boolean;
  comparison?: "rounded" | "inconsistent" | "precision";
};

// Round the ratio once to the nearest binary64 value, with ties to even.
// Converting either side to Number before division can overflow or lose bits.
function roundRatio(numerator: bigint, denominator: bigint): number | null {
  if (numerator === 0n) return 0;

  let exponent = numerator.toString(2).length - denominator.toString(2).length;
  const belowPower =
    exponent >= 0
      ? numerator < denominator << BigInt(exponent)
      : numerator << BigInt(-exponent) < denominator;
  if (belowPower) exponent--;
  if (exponent > 1023) return null;

  // Normal values have 53 significant bits. Subnormals share a fixed step.
  const shift = Math.max(exponent - 52, -1074);
  const dividend = numerator << BigInt(Math.max(0, -shift));
  const divisor = denominator << BigInt(Math.max(0, shift));
  let mantissa = dividend / divisor;
  const twiceRemainder = 2n * (dividend % divisor);
  if (
    twiceRemainder > divisor ||
    (twiceRemainder === divisor && mantissa % 2n !== 0n)
  ) {
    mantissa++;
  }
  const value = Number(mantissa) * 2 ** shift;
  return value > 0 && Number.isFinite(value) ? value : null;
}

// Match the scorer's decimal interpretation, including scientific notation.
function decimalMultiplier(value: number) {
  const [mantissa, exponent = "0"] = String(value).split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  const power = Number(exponent) - fraction.length;
  return {
    numerator: BigInt(whole + fraction) * 10n ** BigInt(Math.max(power, 0)),
    denominator: 10n ** BigInt(Math.max(-power, 0)),
  };
}

function computeSpaceBreakdown(
  score: LoadScore,
  multiplier: number,
  { input, itemCountAdjustment = 0 }: WarningCountVersusSpaceOptions,
): SpaceBreakdown {
  const { contextCapacity, tokensUsed, percentUsed } = score;
  if (
    percentUsed === null ||
    contextCapacity === null ||
    contextCapacity === 0
  ) {
    return { percentUsed: null, spaceContribution: null, leader: null };
  }

  const reportedPercentage =
    Number.isFinite(percentUsed) && (percentUsed !== 0 || tokensUsed === 0)
      ? percentUsed
      : null;

  // Without the original items, score the reported totals as one aggregate.
  // A count-adjusted score can have tokens but no counted items. In that
  // case cancel the one resident required to carry the aggregate tokens.
  const adjustment = input
    ? itemCountAdjustment
    : score.itemCount === 0 && tokensUsed > 0
      ? -1
      : 0;
  const source: LoadScoreInput = input
    ? { ...input, multiplier }
    : {
        items: [],
        residentCount: score.itemCount - adjustment,
        residentTokens: tokensUsed,
        totalContext: contextCapacity,
        multiplier,
      };
  const reconstructed = calculateLoadScore(source, adjustment);
  if (
    reconstructed.itemCount !== score.itemCount ||
    reconstructed.tokensUsed !== tokensUsed ||
    reconstructed.contextCapacity !== contextCapacity ||
    reconstructed.display !== score.display ||
    reconstructed.rawScore !== score.rawScore ||
    reconstructed.percentUsed !== percentUsed
  ) {
    if (input) throw new RangeError("input does not match the load score");
    return {
      percentUsed: reportedPercentage,
      spaceContribution: null,
      leader: null,
      comparison:
        reconstructed.display === score.display ? "precision" : "inconsistent",
    };
  }

  // With unit weight, twice the exact score minus the unadjusted count
  // is the percentage. This also works when the real multiplier is zero.
  const raw = exactLoadScoreRaw({ ...source, multiplier: 1 });
  if (raw === null) {
    return {
      percentUsed: reportedPercentage,
      spaceContribution: null,
      leader: null,
    };
  }
  const unadjustedCount = BigInt(score.itemCount) - BigInt(adjustment);
  const percentNumerator =
    2n * raw.numerator - unadjustedCount * raw.denominator;
  // Round each result independently so underflow or overflow in one
  // cannot affect the other or the comparison.
  const factor = decimalMultiplier(multiplier);
  const numerator = percentNumerator * factor.numerator;
  const denominator = 2n * raw.denominator * factor.denominator;
  const difference = 2n * numerator - BigInt(score.itemCount) * denominator;
  const spaceContribution = roundRatio(numerator, denominator);
  let leader: SpaceBreakdown["leader"] = null;
  if (spaceContribution !== null) {
    if (difference > 0n) leader = "occupied space";
    else if (difference < 0n) leader = "item count";
    else leader = "tie";
  }
  return {
    percentUsed: roundRatio(percentNumerator, raw.denominator),
    spaceContribution,
    leader,
    // Even identical score fields can hide different sums of item tokens.
    estimated: !input && tokensUsed > 0,
    // Equal terms would give a total of exactly itemCount. At that display
    // value the headline cannot resolve a tie or a lead below half a tenth.
    comparison:
      !input && score.display === String(score.itemCount)
        ? "rounded"
        : undefined,
  };
}

function buildExplanationLines(
  score: LoadScore,
  multiplier: number,
  itemCountContribution: number,
  {
    percentUsed,
    spaceContribution,
    leader,
    comparison,
    estimated,
  }: SpaceBreakdown,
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
    let contribution = "unavailable";
    if (spaceContribution !== null) {
      contribution = formatCalculated(spaceContribution, itemCountContribution);
      if (spaceContribution === itemCountContribution && leader !== "tie") {
        const direction = leader === "occupied space" ? "over" : "under";
        contribution = `just ${direction} ${contribution}`;
      }
    }
    const label = estimated
      ? "Occupied space (estimate from rounded totals)"
      : "Occupied space";
    lines.push(
      `${label}: ${usage} with multiplier ${formatNumber(multiplier)} (contribution: ${contribution}).`,
    );
    const qualifier =
      comparison === "rounded" ? " based on the rounded totals" : "";
    if (comparison === "inconsistent") {
      lines.push("The rounded totals cannot reproduce the displayed score.");
    } else if (comparison === "precision") {
      lines.push(
        "The rounded totals lack the precision needed to reproduce the score or percentage.",
      );
    } else if (leader === "tie") {
      lines.push(
        `Item count and occupied space contribute equally${qualifier}.`,
      );
    } else if (leader !== null) {
      lines.push(`More of the score comes from ${leader}${qualifier}.`);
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
  const multiplier = validateMultiplier(
    options.multiplier ?? options.input?.multiplier,
  );
  if (
    options.input?.multiplier !== undefined &&
    options.input.multiplier !== multiplier
  ) {
    throw new RangeError("multiplier does not match the original input");
  }
  const frozenScore: LoadScore = Object.freeze({ ...score });
  const frozenWarning: ScoreWarning = Object.freeze({ ...warning });
  const estimateLabel =
    options.estimateLabel === undefined || options.estimateLabel === null
      ? null
      : options.estimateLabel;
  const includeExplanation = options.includeExplanation === true;

  const itemCountContribution = frozenScore.itemCount / 2;
  const space = computeSpaceBreakdown(frozenScore, multiplier, options);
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
    percentUsed: space.percentUsed,
    spaceContribution: space.spaceContribution,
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

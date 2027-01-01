import type { LoadScore } from "../../core/src/load-score.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import {
  describeScore,
  type DescribeScoreOptions,
  type ScoreWarning,
} from "./score-warning.ts";

export type WarningConfirmationBasis = {
  readonly score: LoadScore;
  readonly options: DescribeScoreOptions;
};

export type WarningConfirmationBasisComparison = {
  readonly before: WarningConfirmationBasis;
  readonly after: WarningConfirmationBasis;
};

export type WarningConfirmationBasisRow = {
  readonly label: "Before" | "After";
  readonly score: LoadScore;
  readonly warning: ScoreWarning;
};

export type WarningConfirmationBasisComparisonResult = {
  readonly rows: readonly [
    WarningConfirmationBasisRow,
    WarningConfirmationBasisRow,
  ];
  readonly view: PickerView;
};

const DEFAULT_MAX_FRACTION_DIGITS = 2;
const MAX_LOCALIZED_FRACTION_DIGITS = 20;

function formatNumber(
  value: number | null,
  maximumFractionDigits = DEFAULT_MAX_FRACTION_DIGITS,
): string {
  return value === null
    ? "Unavailable"
    : new Intl.NumberFormat("en-US", { maximumFractionDigits }).format(value);
}

function formatNumberPair(
  before: number | null,
  after: number | null,
): readonly [string, string] {
  const beforeDefault = formatNumber(before);
  const afterDefault = formatNumber(after);
  if (
    before === null ||
    after === null ||
    before === after ||
    beforeDefault !== afterDefault
  ) {
    return [beforeDefault, afterDefault];
  }

  for (
    let digits = DEFAULT_MAX_FRACTION_DIGITS + 1;
    digits <= MAX_LOCALIZED_FRACTION_DIGITS;
    digits += 1
  ) {
    const beforeFormatted = formatNumber(before, digits);
    const afterFormatted = formatNumber(after, digits);
    if (beforeFormatted !== afterFormatted) {
      return [beforeFormatted, afterFormatted];
    }
  }

  return [String(before), String(after)];
}

function confirmationText(warning: ScoreWarning): string {
  switch (warning.confirm) {
    case "none":
      return "No confirmation required";
    case "click":
      return "Person present: click confirmation required";
    case "waiting":
      return "Waiting for a person; load paused";
  }
}

function estimateText(warning: ScoreWarning): string {
  return warning.note ?? "Measured inputs; no estimate reported";
}

function rowView(
  row: WarningConfirmationBasisRow,
  tokensText: string,
  capacityText: string,
): ViewNode {
  const { score, warning } = row;
  return el(
    "section",
    { "aria-label": `${row.label} load basis` },
    el("h3", {}, row.label),
    el(
      "dl",
      {},
      el("dt", {}, "Displayed score and level"),
      el("dd", {}, `${warning.symbol} ${warning.label} — ${warning.score}`),
      el("dt", {}, "Items counted"),
      el("dd", {}, formatNumber(score.itemCount)),
      el("dt", {}, "Occupied tokens"),
      el("dd", {}, tokensText),
      el("dt", {}, "Measured capacity"),
      el("dd", {}, capacityText),
      el("dt", {}, "Estimate"),
      el("dd", {}, estimateText(warning)),
      el("dt", {}, "Confirmation"),
      el("dd", {}, confirmationText(warning)),
    ),
    ...(warning.message === null ? [] : [el("p", {}, warning.message)]),
  );
}

/** Compose score basis and confirmation state for two picker previews. */
export function compareWarningConfirmationBasis(
  input: WarningConfirmationBasisComparison,
): WarningConfirmationBasisComparisonResult {
  const rows = [
    {
      label: "Before" as const,
      score: input.before.score,
      warning: describeScore(input.before.score, input.before.options),
    },
    {
      label: "After" as const,
      score: input.after.score,
      warning: describeScore(input.after.score, input.after.options),
    },
  ] as const;
  const formattedTokens = formatNumberPair(
    rows[0].score.tokensUsed,
    rows[1].score.tokensUsed,
  );
  const formattedCapacity = formatNumberPair(
    rows[0].score.contextCapacity,
    rows[1].score.contextCapacity,
  );

  const view: PickerView = {
    title: "Before and after load comparison",
    body: [
      el("h2", {}, "Before and after load comparison"),
      el(
        "p",
        {},
        "A lower item count can still have a higher warning when measured context capacity is smaller. The score reflects both item count and occupied tokens relative to capacity.",
      ),
      rowView(rows[0], formattedTokens[0], formattedCapacity[0]),
      rowView(rows[1], formattedTokens[1], formattedCapacity[1]),
    ],
    announcement: rows
      .map(
        (row, index) =>
          `${row.label}: ${row.warning.label}, score ${row.warning.score}; ${row.score.itemCount} items, ${formattedTokens[index]} occupied tokens, ${formattedCapacity[index]} capacity; ${confirmationText(row.warning)}. ${estimateText(row.warning)}`,
      )
      .join(" "),
  };

  return Object.freeze({ rows, view });
}

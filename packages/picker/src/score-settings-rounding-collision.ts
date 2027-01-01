import {
  checkScoreSettings,
  scoreWithSettings,
  type ScoreSettings,
  type SettingsCheck,
} from "../../core/src/score-settings.ts";
import {
  exactLoadScoreRaw,
  type ExactLoadScoreRaw,
  type LoadScore,
  type LoadScoreInput,
} from "../../core/src/load-score.ts";
import { el, type ViewNode } from "./picker-view.ts";

export type ScoreCollisionExample = {
  name: string;
  input: Omit<LoadScoreInput, "multiplier">;
};

type ScoredCollisionExample = {
  name: string;
  countShare: number;
  spaceShare: number | null;
  score: LoadScore;
};

export type ScoreSettingsRoundingCollision =
  | {
      valid: true;
      readOnly: true;
      savedSettings: ScoreSettings;
      proposedSettings: ScoreSettings;
      saved: [ScoredCollisionExample, ScoredCollisionExample];
      proposed: [ScoredCollisionExample, ScoredCollisionExample];
      savedShareDisplay: boolean;
      proposedShareDisplay: boolean;
      multiplierChanged: boolean;
      multiplierSeparatesDisplay: boolean;
      explanation: string;
      problems: [];
    }
  | {
      valid: false;
      readOnly: true;
      saved: [];
      proposed: [];
      problems: string[];
      explanation: string;
    };

function check(value: unknown, label: string): SettingsCheck {
  const result = checkScoreSettings(value);
  return result.ok
    ? result
    : {
        ok: false,
        problems: result.problems.map((problem) => `${label}: ${problem}`),
      };
}

function fractionToNumber(num: bigint, den: bigint): number {
  if (num <= 0n) return 0;

  let exp = num.toString(2).length - den.toString(2).length;
  const scaledLess =
    exp >= 0 ? num < den << BigInt(exp) : num << BigInt(-exp) < den;
  if (scaledLess) exp -= 1;

  if (exp > 1023) return Infinity;
  if (exp < -1075) return 0;

  const shift = exp >= -1022 ? exp - 52 : -1074;
  const dividend = shift >= 0 ? num : num << BigInt(-shift);
  const divisor = shift >= 0 ? den << BigInt(shift) : den;

  let mantissa = dividend / divisor;
  const twiceRemainder = (dividend % divisor) << 1n;
  if (
    twiceRemainder > divisor ||
    (twiceRemainder === divisor && (mantissa & 1n) === 1n)
  ) {
    mantissa += 1n;
  }

  if (exp >= -1022 && mantissa === 1n << 53n) {
    mantissa >>= 1n;
    exp += 1;
    if (exp > 1023) return Infinity;
    return Number(mantissa) * 2 ** (exp - 52);
  }

  if (mantissa === 0n) return 0;
  return Number(mantissa) * 2 ** shift;
}

function spaceShareFromExact(
  exact: ExactLoadScoreRaw,
  itemCount: number,
): number {
  // exact raw score = itemCount / 2 + spaceShare
  const numerator =
    2n * exact.numerator - BigInt(itemCount) * exact.denominator;
  const denominator = 2n * exact.denominator;
  return fractionToNumber(numerator, denominator);
}

function scoreExample(
  example: ScoreCollisionExample,
  settings: ScoreSettings,
): ScoredCollisionExample {
  const score = scoreWithSettings(example.input, settings);
  const exact = exactLoadScoreRaw({
    ...example.input,
    multiplier: settings.multiplier,
  });
  return {
    name: example.name,
    countShare: score.itemCount / 2,
    spaceShare:
      score.level === null || exact === null
        ? null
        : spaceShareFromExact(exact, score.itemCount),
    score,
  };
}

/** Compare two supplied loads under saved and proposed settings without writing. */
export function compareScoreSettingsRoundingCollision(
  examples: readonly [ScoreCollisionExample, ScoreCollisionExample],
  saved: unknown,
  proposed: unknown,
): ScoreSettingsRoundingCollision {
  const savedCheck = check(saved, "Saved settings");
  const proposedCheck = check(proposed, "Proposed settings");
  const problems = [
    ...(!savedCheck.ok ? savedCheck.problems : []),
    ...(!proposedCheck.ok ? proposedCheck.problems : []),
  ];
  if (!savedCheck.ok || !proposedCheck.ok) {
    return {
      valid: false,
      readOnly: true,
      saved: [],
      proposed: [],
      problems,
      explanation: "Correct the settings before comparing these loads.",
    };
  }

  const savedScores = examples.map((example) =>
    scoreExample(example, savedCheck.settings),
  ) as [ScoredCollisionExample, ScoredCollisionExample];
  const proposedScores = examples.map((example) =>
    scoreExample(example, proposedCheck.settings),
  ) as [ScoredCollisionExample, ScoredCollisionExample];
  const savedShareDisplay =
    savedScores[0].score.level !== null &&
    savedScores[1].score.level !== null &&
    savedScores[0].score.display === savedScores[1].score.display;
  const proposedShareDisplay =
    proposedScores[0].score.level !== null &&
    proposedScores[1].score.level !== null &&
    proposedScores[0].score.display === proposedScores[1].score.display;
  const multiplierChanged =
    savedCheck.settings.multiplier !== proposedCheck.settings.multiplier;
  const multiplierSeparatesDisplay =
    multiplierChanged && savedShareDisplay && !proposedShareDisplay;

  const hasUnknown =
    savedScores.some(({ score }) => score.level === null) ||
    proposedScores.some(({ score }) => score.level === null);
  const hasUnrepresentable =
    savedScores.some(
      ({ spaceShare }) => spaceShare !== null && !Number.isFinite(spaceShare),
    ) ||
    proposedScores.some(
      ({ spaceShare }) => spaceShare !== null && !Number.isFinite(spaceShare),
    );
  const explanation = hasUnknown
    ? hasUnrepresentable
      ? "Capacity is unknown for at least one load, and at least one known space share is unrepresentable as a finite number, so any collision cannot be shown completely."
      : "Capacity is unknown for at least one load, so its score and any collision cannot be shown."
    : savedShareDisplay
      ? hasUnrepresentable
        ? "Both loads round to the same displayed score under saved settings. A threshold change can change their level labels, but cannot distinguish these equal displays. At least one space share exceeds the representable number range."
        : "Both loads round to the same displayed score under saved settings. A threshold change can change their level labels, but cannot distinguish these equal displays."
      : hasUnrepresentable
        ? "These loads already have different displayed scores under saved settings. At least one space share exceeds the representable number range."
        : "These loads already have different displayed scores under saved settings.";

  return {
    valid: true,
    readOnly: true,
    savedSettings: { ...savedCheck.settings },
    proposedSettings: { ...proposedCheck.settings },
    saved: savedScores,
    proposed: proposedScores,
    savedShareDisplay,
    proposedShareDisplay,
    multiplierChanged,
    multiplierSeparatesDisplay,
    explanation,
    problems: [],
  };
}

function levelLabel(level: LoadScore["level"]): string {
  switch (level) {
    case "good":
      return "Good";
    case "warning":
      return "Warning";
    case "slow-down":
      return "Slow down";
    case "strong-warning":
      return "Strong warning";
    case null:
      return "Unknown";
  }
}

function formatSpaceShare(spaceShare: number | null): string {
  if (spaceShare === null) return "unknown";
  if (!Number.isFinite(spaceShare)) return "unrepresentable";
  return String(spaceShare);
}

function scoreCell(row: ScoredCollisionExample): ViewNode {
  return el(
    "td",
    {},
    `${row.score.display} — ${levelLabel(row.score.level)}; count share ${row.countShare}; space share ${formatSpaceShare(row.spaceShare)}`,
  );
}

export function scoreSettingsRoundingCollisionSection(
  examples: readonly [ScoreCollisionExample, ScoreCollisionExample],
  saved: unknown,
  proposed: unknown,
): ViewNode {
  const preview = compareScoreSettingsRoundingCollision(
    examples,
    saved,
    proposed,
  );
  const body: ViewNode[] = [
    el("h2", {}, "Compare loads that round to the same score"),
  ];

  if (!preview.valid) {
    body.push(
      el("p", {}, preview.explanation),
      el(
        "ul",
        { class: "error", role: "alert" },
        ...preview.problems.map((problem) => el("li", {}, problem)),
      ),
    );
    return el(
      "section",
      { "aria-label": "Score rounding collision preview" },
      ...body,
    );
  }

  const hasUnknown =
    preview.saved.some(({ score }) => score.level === null) ||
    preview.proposed.some(({ score }) => score.level === null);
  const hasUnrepresentable =
    preview.saved.some(
      ({ spaceShare }) => spaceShare !== null && !Number.isFinite(spaceShare),
    ) ||
    preview.proposed.some(
      ({ spaceShare }) => spaceShare !== null && !Number.isFinite(spaceShare),
    );

  body.push(
    el("p", {}, preview.explanation),
    el(
      "p",
      {},
      hasUnknown
        ? "Capacity is unknown, so no score collision can be shown."
        : preview.savedShareDisplay
          ? "The saved display is shared by both loads; there is no precise threshold between identical displayed values."
          : "The saved displays differ, so these examples are already distinguishable.",
    ),
    ...(hasUnrepresentable
      ? [
          el(
            "p",
            {},
            "A space share marked unrepresentable exceeds the finite number range even though context capacity is known.",
          ),
        ]
      : []),
    el(
      "table",
      {},
      el(
        "thead",
        {},
        el(
          "tr",
          {},
          el("th", { scope: "col" }, "Load"),
          el("th", { scope: "col" }, "Saved"),
          el("th", { scope: "col" }, "Proposed"),
        ),
      ),
      el(
        "tbody",
        {},
        ...preview.saved.map((row, index) =>
          el(
            "tr",
            {},
            el("th", { scope: "row" }, row.name),
            scoreCell(row),
            scoreCell(preview.proposed[index]!),
          ),
        ),
      ),
    ),
    ...(hasUnknown
      ? []
      : [
          el(
            "p",
            {},
            preview.multiplierSeparatesDisplay
              ? "The proposed multiplier separates the displayed scores."
              : preview.savedShareDisplay
                ? preview.multiplierChanged
                  ? "The proposed multiplier does not separate the displayed scores."
                  : "The multiplier is unchanged, so the displayed scores stay together."
                : preview.proposedShareDisplay
                  ? "The proposed multiplier brings the displayed scores together."
                  : "The displayed scores are already distinct and remain distinct.",
          ),
        ]),
    el(
      "p",
      {},
      "When capacity is unknown, the score and level are shown as unknown. Invalid settings are reported before either load is scored. This preview does not save settings.",
    ),
  );
  return el(
    "section",
    { "aria-label": "Score rounding collision preview" },
    ...body,
  );
}

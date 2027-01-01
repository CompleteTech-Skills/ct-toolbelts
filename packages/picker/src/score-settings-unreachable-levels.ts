import type {
  LoadScore,
  LoadScoreInput,
  LoadScoreLevel,
} from "../../core/src/load-score.ts";
import {
  scoreWithSettings,
  type ScoreSettings,
} from "../../core/src/score-settings.ts";

const LEVEL_LIMITS: ReadonlyArray<{
  level: Exclude<LoadScoreLevel, "good">;
  setting: keyof Pick<ScoreSettings, "warning" | "slowDown" | "strongWarning">;
}> = [
  { level: "warning", setting: "warning" },
  { level: "slow-down", setting: "slowDown" },
  { level: "strong-warning", setting: "strongWarning" },
];

export type UnreachableScoreLevelsExplanation = {
  /** Preview using the real item sizes and supplied context information. */
  preview: LoadScore;
  /** Hypothetical score with all item token costs set to zero. */
  minimum: LoadScore;
  /** Levels whose limits the count-only minimum already reaches. */
  unavoidableLevels: Array<Exclude<LoadScoreLevel, "good">>;
  explanation: string;
};

/** Explain which custom warning levels the loaded item count already reaches. */
export function explainUnreachableScoreLevels(
  input: Omit<LoadScoreInput, "multiplier">,
  settings: ScoreSettings,
): UnreachableScoreLevelsExplanation {
  const preview = scoreWithSettings(input, settings);
  const minimumInput: LoadScoreInput = {
    ...input,
    items: input.items.map((item) => ({ ...item, tokens: 0 })),
    totalContext: 1,
    freeContext: undefined,
    residentTokens: input.residentCount === undefined ? undefined : 0,
    multiplier: settings.multiplier,
  };
  const minimum = scoreWithSettings(minimumInput, settings);
  const minimumValue = Number(minimum.display);
  const unavoidableLevels = LEVEL_LIMITS.filter(
    ({ setting }) => minimumValue >= settings[setting],
  ).map(({ level }) => level);
  const levelText =
    unavoidableLevels.length === 0
      ? "No warning level is unavoidable from the current item count alone."
      : `Already unavoidable even with more context: ${unavoidableLevels.join(", ")}.`;
  const actualText =
    preview.level === null
      ? "The actual preview is unknown because context capacity is unknown."
      : `The actual preview is ${preview.display} (${preview.level}).`;

  return {
    preview,
    minimum,
    unavoidableLevels,
    explanation: `Count-only minimum: ${minimum.display}. ${levelText} ${actualText} Estimates and additional item text can raise the minimum.`,
  };
}

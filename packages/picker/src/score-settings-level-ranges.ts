import {
  checkScoreSettings,
  type ScoreSettings,
  type SettingsCheck,
} from "../../core/src/score-settings.ts";
import type { LoadScoreLevel } from "../../core/src/load-score.ts";

export type ScoreSettingsLevelRange = {
  level: LoadScoreLevel;
  /** Inclusive minimum displayed score, or null for no lower bound. */
  minimum: number | null;
  /** Inclusive maximum displayed score, or null for no upper bound. */
  maximum: number | null;
};

export type ScoreSettingsLevelRangesCheck =
  | { ok: true; settings: ScoreSettings; ranges: ScoreSettingsLevelRange[] }
  | Extract<SettingsCheck, { ok: false }>;

function lastDisplayedBelow(boundary: number): number {
  return (Math.round(boundary * 10) - 1) / 10;
}

/** Describe the displayed score bands implied by validated proposed settings. */
export function previewScoreSettingsLevelRanges(
  value: unknown,
): ScoreSettingsLevelRangesCheck {
  const checked = checkScoreSettings(value);
  if (!checked.ok) return checked;

  const { warning, slowDown, strongWarning } = checked.settings;
  return {
    ok: true,
    settings: checked.settings,
    ranges: [
      { level: "good", minimum: null, maximum: lastDisplayedBelow(warning) },
      {
        level: "warning",
        minimum: warning,
        maximum: lastDisplayedBelow(slowDown),
      },
      {
        level: "slow-down",
        minimum: slowDown,
        maximum: lastDisplayedBelow(strongWarning),
      },
      { level: "strong-warning", minimum: strongWarning, maximum: null },
    ],
  };
}

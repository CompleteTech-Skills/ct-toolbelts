import type { LoadScoreInput, LoadScoreLevel } from "./load-score.ts";
import {
  checkScoreSettings,
  scoreWithSettings,
  type ScoreSettings,
} from "./score-settings.ts";

export type SettingsWarningReachStatus =
  "known-capacity" | "unknown-capacity" | "invalid-settings";

export type SettingsWarningReach = {
  status: SettingsWarningReachStatus;
  savedScore: ReturnType<typeof scoreWithSettings> | null;
  draftScore: ReturnType<typeof scoreWithSettings> | null;
  itemCount: number | null;
  /** Mathematical lower bound: itemCount / 2, before one-decimal display rounding. */
  itemCountLowerBound: number | null;
  /** Highest warning level reached by the rounded count-only lower bound. */
  savedUnavoidableLevel: LoadScoreLevel | null;
  draftUnavoidableLevel: LoadScoreLevel | null;
  problems: string[];
};

function unavoidableLevel(
  minimum: number,
  settings: ScoreSettings,
): LoadScoreLevel {
  if (minimum >= settings.strongWarning) return "strong-warning";
  if (minimum >= settings.slowDown) return "slow-down";
  if (minimum >= settings.warning) return "warning";
  return "good";
}

/** Compare saved and draft warning levels, including the fixed item-count floor. */
export function explainSettingsWarningReachByItemCount(
  input: Omit<LoadScoreInput, "multiplier">,
  savedValue: unknown,
  draftValue: unknown,
): SettingsWarningReach {
  const savedCheck = checkScoreSettings(savedValue);
  const draftCheck = checkScoreSettings(draftValue);
  if (!savedCheck.ok || !draftCheck.ok) {
    return {
      status: "invalid-settings",
      savedScore: null,
      draftScore: null,
      itemCount: null,
      itemCountLowerBound: null,
      savedUnavoidableLevel: null,
      draftUnavoidableLevel: null,
      problems: [
        ...(!savedCheck.ok
          ? savedCheck.problems.map((p) => `Saved: ${p}`)
          : []),
        ...(!draftCheck.ok
          ? draftCheck.problems.map((p) => `Draft: ${p}`)
          : []),
      ],
    };
  }

  const savedScore = scoreWithSettings(input, savedCheck.settings);
  const draftScore = scoreWithSettings(input, draftCheck.settings);
  const itemCount = savedScore.itemCount;
  const itemCountLowerBound = itemCount / 2;
  const hasKnownCapacity = savedScore.display !== "unknown";

  return {
    status: hasKnownCapacity ? "known-capacity" : "unknown-capacity",
    savedScore,
    draftScore,
    itemCount,
    itemCountLowerBound,
    savedUnavoidableLevel: unavoidableLevel(
      itemCountLowerBound,
      savedCheck.settings,
    ),
    draftUnavoidableLevel: unavoidableLevel(
      itemCountLowerBound,
      draftCheck.settings,
    ),
    problems: [],
  };
}

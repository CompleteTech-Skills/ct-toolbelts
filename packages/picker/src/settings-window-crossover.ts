import type {
  LoadScore,
  LoadScoreInput,
  LoadScoreLevel,
} from "../../core/src/load-score.ts";
import { calculateResidentTokenTotal } from "../../core/src/load-score.ts";
import {
  checkScoreSettings,
  scoreWithSettings,
  type ScoreSettings,
} from "../../core/src/score-settings.ts";

type ThresholdKey = "warning" | "slowDown" | "strongWarning";
type WarningLevel = Exclude<LoadScoreLevel, "good">;

const LEVELS: readonly {
  key: ThresholdKey;
  level: WarningLevel;
  label: string;
}[] = [
  { key: "warning", level: "warning", label: "Warning" },
  { key: "slowDown", level: "slow-down", label: "Slow down" },
  { key: "strongWarning", level: "strong-warning", label: "Strong warning" },
];

export type SettingsWindowCrossoverInput = Pick<
  LoadScoreInput,
  "items" | "residentTokens" | "residentCount"
>;

export type WindowCrossoverSide =
  | {
      status: "finite";
      totalWindow: number;
      freeSpace: number;
      previousTotalWindow: number;
      previousFreeSpace: number | null;
      score: LoadScore;
      previousScore: LoadScore;
      freeSpaceScore: LoadScore;
      previousFreeSpaceScore: LoadScore | null;
    }
  | { status: "unavoidable"; countOnlyScore: LoadScore }
  | { status: "invalid"; problems: string[] };

export type SettingsWindowCrossover =
  | {
      valid: true;
      readOnly: true;
      savedSettings: ScoreSettings;
      proposedSettings: ScoreSettings;
      thresholds: Array<{
        key: ThresholdKey;
        level: WarningLevel;
        label: string;
        saved: WindowCrossoverSide;
        proposed: WindowCrossoverSide;
      }>;
      explanation: string;
      problems: [];
    }
  | { valid: false; readOnly: true; thresholds: []; problems: string[] };

function safeForThreshold(score: LoadScore, threshold: number): boolean {
  return score.level !== null && Number(score.display) < threshold;
}

function crossover(
  input: SettingsWindowCrossoverInput,
  settings: ScoreSettings,
  entry: (typeof LEVELS)[number],
): WindowCrossoverSide {
  const countOnlyInput: LoadScoreInput = {
    ...input,
    items: input.items.map((item) => ({ ...item, tokens: 0 })),
    totalContext: 1,
    freeContext: undefined,
    residentTokens: input.residentCount === undefined ? undefined : 0,
    multiplier: settings.multiplier,
  };
  const countOnlyScore = scoreWithSettings(countOnlyInput, settings);
  const threshold = settings[entry.key];
  if (!safeForThreshold(countOnlyScore, threshold)) {
    return { status: "unavoidable", countOnlyScore };
  }

  const scoreAtTotal = (window: number) => {
    const base: Omit<LoadScoreInput, "multiplier"> = { ...input };
    return scoreWithSettings(
      { ...base, totalContext: window, freeContext: undefined },
      settings,
    );
  };
  const scoreAtFree = (free: number) =>
    scoreWithSettings(
      {
        ...input,
        totalContext: undefined,
        freeContext: free,
      },
      settings,
    );
  const findMinimum = (
    scoreAt: (capacity: number) => LoadScore,
    minimum: number,
  ): { value: number; score: LoadScore; previous: LoadScore | null } | null => {
    let low = minimum - 1;
    let high = minimum;
    while (!safeForThreshold(scoreAt(high), threshold)) {
      low = high;
      if (high === Number.MAX_SAFE_INTEGER) return null;
      high = high === 0 ? 1 : Math.min(high * 2, Number.MAX_SAFE_INTEGER);
    }
    while (high - low > 1) {
      const middle = low + Math.floor((high - low) / 2);
      if (safeForThreshold(scoreAt(middle), threshold)) high = middle;
      else low = middle;
    }
    const score = scoreAt(high);
    const previous = high === 0 ? null : scoreAt(high - 1);
    return safeForThreshold(score, threshold) &&
      (previous === null || !safeForThreshold(previous, threshold))
      ? { value: high, score, previous }
      : null;
  };
  const total = findMinimum(scoreAtTotal, 1);
  const free = findMinimum(scoreAtFree, 0);
  if (!total || !free) {
    return {
      status: "invalid",
      problems: [
        "Could not verify the neighboring whole context windows within the safe integer range.",
      ],
    };
  }
  return {
    status: "finite",
    totalWindow: total.value,
    freeSpace: free.value,
    previousTotalWindow: total.value - 1,
    previousFreeSpace: free.value === 0 ? null : free.value - 1,
    score: total.score,
    previousScore: total.previous!,
    freeSpaceScore: free.score,
    previousFreeSpaceScore: free.previous,
  };
}

/** Compare smallest safe whole windows under saved and proposed settings, without writes. */
export function settingsWindowCrossover(
  input: SettingsWindowCrossoverInput,
  saved: unknown,
  proposed: unknown,
): SettingsWindowCrossover {
  const savedCheck = checkScoreSettings(saved);
  const proposedCheck = checkScoreSettings(proposed);
  const problems = [
    ...(!savedCheck.ok
      ? savedCheck.problems.map((problem) => `Saved settings: ${problem}`)
      : []),
    ...(!proposedCheck.ok
      ? proposedCheck.problems.map((problem) => `Proposed settings: ${problem}`)
      : []),
  ];
  if (!savedCheck.ok || !proposedCheck.ok) {
    return { valid: false, readOnly: true, thresholds: [], problems };
  }

  const thresholds = LEVELS.map((entry) => ({
    key: entry.key,
    level: entry.level,
    label: entry.label,
    saved: crossover(input, savedCheck.settings, entry),
    proposed: crossover(input, proposedCheck.settings, entry),
  }));
  const failures = thresholds.flatMap(({ saved, proposed }) =>
    [saved, proposed].flatMap((side) =>
      side.status === "invalid" ? side.problems : [],
    ),
  );
  if (failures.length > 0) {
    return { valid: false, readOnly: true, thresholds: [], problems: failures };
  }
  return {
    valid: true,
    readOnly: true,
    savedSettings: { ...savedCheck.settings },
    proposedSettings: { ...proposedCheck.settings },
    thresholds,
    explanation: `Total window is the session-start capacity. Free space is measured separately for a mid-session load with ${calculateResidentTokenTotal(input)} resident tokens; each finite answer is checked against the immediately smaller whole value in its own units. Zero free space has no smaller non-negative free-space value to test. A count-only unavoidable warning has no finite crossover.`,
    problems: [],
  };
}

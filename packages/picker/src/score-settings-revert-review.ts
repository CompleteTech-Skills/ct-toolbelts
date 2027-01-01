import {
  DEFAULT_SCORE_SETTINGS,
  checkScoreSettings,
  scoreWithSettings,
  type ScoreSettings,
} from "../../core/src/score-settings.ts";
import type { LoadScore, LoadScoreInput } from "../../core/src/load-score.ts";
import { el, type ViewNode } from "./picker-view.ts";
import { describeScore, type ScoreWarning } from "./score-warning.ts";

type SettingKey = keyof ScoreSettings;

const SETTING_KEYS: readonly SettingKey[] = [
  "warning",
  "slowDown",
  "strongWarning",
  "multiplier",
];

const SETTING_LABELS: Readonly<Record<SettingKey, string>> = {
  warning: "Warning threshold",
  slowDown: "Slow down threshold",
  strongWarning: "Strong warning threshold",
  multiplier: "Multiplier",
};

export type ScoreSettingsRevertReviewOptions = {
  estimate: boolean;
  personPresent: boolean;
};

export type ScoreSettingsRevertReview =
  | {
      valid: true;
      settings: Array<{
        key: SettingKey;
        label: string;
        saved: number;
        restored: number;
        changed: boolean;
      }>;
      changedFields: SettingKey[];
      alreadyDefault: boolean;
      current: { score: LoadScore; warning: ScoreWarning };
      restored: { score: LoadScore; warning: ScoreWarning };
      scoreChanged: boolean;
      confirmationChanged: boolean;
      problems: [];
    }
  | { valid: false; problems: string[] };

export function scoreSettingsRevertReview(
  saved: unknown,
  loadInput: Omit<LoadScoreInput, "multiplier">,
  options: ScoreSettingsRevertReviewOptions,
): ScoreSettingsRevertReview {
  const checked = checkScoreSettings(saved);
  if (!checked.ok) {
    return {
      valid: false,
      problems: checked.problems.map((problem) => `Saved settings: ${problem}`),
    };
  }

  const currentScore = scoreWithSettings(loadInput, checked.settings);
  const restoredScore = scoreWithSettings(loadInput, DEFAULT_SCORE_SETTINGS);
  const currentWarning = describeScore(currentScore, options);
  const restoredWarning = describeScore(restoredScore, options);
  const settings = SETTING_KEYS.map((key) => ({
    key,
    label: SETTING_LABELS[key],
    saved: checked.settings[key],
    restored: DEFAULT_SCORE_SETTINGS[key],
    changed: checked.settings[key] !== DEFAULT_SCORE_SETTINGS[key],
  }));

  return {
    valid: true,
    settings,
    changedFields: settings
      .filter((setting) => setting.changed)
      .map(({ key }) => key),
    alreadyDefault: settings.every((setting) => !setting.changed),
    current: { score: currentScore, warning: currentWarning },
    restored: { score: restoredScore, warning: restoredWarning },
    scoreChanged:
      currentScore.display !== restoredScore.display ||
      currentScore.level !== restoredScore.level,
    confirmationChanged: currentWarning.confirm !== restoredWarning.confirm,
    problems: [],
  };
}

function confirmationName(value: ScoreWarning["confirm"]): string {
  switch (value) {
    case "none":
      return "No confirmation";
    case "click":
      return "Click confirmation";
    case "waiting":
      return "Waiting request";
  }
}

function warningSummary(score: LoadScore, warning: ScoreWarning): string {
  return `${warning.score} — ${warning.label}`;
}

export function scoreSettingsRevertReviewSection(
  saved: unknown,
  loadInput: Omit<LoadScoreInput, "multiplier">,
  options: ScoreSettingsRevertReviewOptions,
): ViewNode {
  const review = scoreSettingsRevertReview(saved, loadInput, options);
  const body: ViewNode[] = [
    el("h2", {}, "Review restoring default score settings"),
  ];
  if (!review.valid) {
    body.push(
      el(
        "ul",
        { class: "error", role: "alert" },
        ...review.problems.map((problem) => el("li", {}, problem)),
      ),
    );
  } else {
    const changes = review.alreadyDefault
      ? "Settings already match the defaults."
      : `Restoring defaults changes: ${review.changedFields.map((key) => SETTING_LABELS[key]).join(", ")}.`;
    body.push(
      el("p", {}, changes),
      el(
        "table",
        {},
        el(
          "thead",
          {},
          el(
            "tr",
            {},
            el("th", { scope: "col" }, "Setting"),
            el("th", { scope: "col" }, "Saved"),
            el("th", { scope: "col" }, "After restore"),
          ),
        ),
        el(
          "tbody",
          {},
          ...review.settings.map((setting) =>
            el(
              "tr",
              {},
              el("th", { scope: "row" }, setting.label),
              el("td", {}, String(setting.saved)),
              el("td", {}, String(setting.restored)),
            ),
          ),
        ),
      ),
      el(
        "p",
        {},
        `Current load: ${warningSummary(review.current.score, review.current.warning)}. ${confirmationName(review.current.warning.confirm)}.`,
      ),
      el(
        "p",
        {},
        `After restore: ${warningSummary(review.restored.score, review.restored.warning)}. ${confirmationName(review.restored.warning.confirm)}.`,
      ),
      el(
        "p",
        {},
        review.confirmationChanged
          ? "The confirmation requirement changes."
          : "The confirmation requirement stays the same.",
      ),
      el(
        "p",
        {},
        review.scoreChanged
          ? "The displayed score or warning level changes."
          : "The displayed score and warning level stay the same.",
      ),
    );
  }
  return el(
    "section",
    { "aria-label": "Score settings reset review" },
    ...body,
  );
}

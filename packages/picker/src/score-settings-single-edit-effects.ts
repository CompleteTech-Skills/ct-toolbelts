import {
  DEFAULT_SCORE_SETTINGS,
  checkScoreSettings,
  scoreWithSettings,
  type ScoreSettings,
} from "../../core/src/score-settings.ts";
import type { LoadScore, LoadScoreInput } from "../../core/src/load-score.ts";
import { el, type ActionValues, type ViewNode } from "./picker-view.ts";
import { plainDecimal, readScoreSettings } from "./score-settings-view.ts";

type SettingKey = keyof ScoreSettings;

const SETTING_KEYS: readonly SettingKey[] = [
  "warning",
  "slowDown",
  "strongWarning",
  "multiplier",
];

const SETTING_LABELS: Readonly<Record<SettingKey, string>> = {
  warning: "Warning limit",
  slowDown: "Slow down limit",
  strongWarning: "Strong warning limit",
  multiplier: "Multiplier",
};

export type ScoreSettingsSingleEditRow =
  | {
      key: SettingKey;
      label: string;
      savedValue: number;
      draftValue: number;
      status: "evaluated";
      candidate: ScoreSettings;
      score: LoadScore;
      displayChanged: boolean;
      levelChanged: boolean;
      effectChanged: boolean;
      rawScoreChanged: boolean;
      maskedByRounding: boolean;
      problems: [];
    }
  | {
      key: SettingKey;
      label: string;
      savedValue: number;
      draftValue: number;
      status: "invalid-order";
      candidate: ScoreSettings;
      score: null;
      displayChanged: null;
      levelChanged: null;
      effectChanged: null;
      rawScoreChanged: null;
      maskedByRounding: false;
      problems: string[];
    };

export type ScoreSettingsSingleEditEffects =
  | {
      valid: true;
      savedSettings: ScoreSettings;
      draftSettings: ScoreSettings;
      savedScore: LoadScore;
      draftScore: LoadScore;
      changedFields: SettingKey[];
      hasChanges: boolean;
      restoringDefaults: boolean;
      unknownCapacity: boolean;
      scoreChanged: boolean;
      rows: ScoreSettingsSingleEditRow[];
      problems: [];
    }
  | {
      valid: false;
      rows: [];
      problems: string[];
    };

export function scoreSettingsSingleEditEffects(
  saved: unknown,
  draft: ActionValues,
  loadInput: Omit<LoadScoreInput, "multiplier">,
): ScoreSettingsSingleEditEffects {
  const savedCheck = checkScoreSettings(saved);
  if (!savedCheck.ok) {
    return {
      valid: false,
      rows: [],
      problems: savedCheck.problems.map(
        (problem) => `Saved settings: ${problem}`,
      ),
    };
  }

  const draftCheck = readScoreSettings(draft);
  if (!draftCheck.ok) {
    return { valid: false, rows: [], problems: draftCheck.problems };
  }

  const savedSettings = savedCheck.settings;
  const draftSettings = draftCheck.settings;
  const savedScore = scoreWithSettings(loadInput, savedSettings);
  const draftScore = scoreWithSettings(loadInput, draftSettings);

  const changedFields: SettingKey[] = [];
  const rows: ScoreSettingsSingleEditRow[] = [];

  for (const key of SETTING_KEYS) {
    if (draftSettings[key] === savedSettings[key]) continue;
    changedFields.push(key);

    // Revert only this single field to its saved value without sorting or repairing.
    const candidate: ScoreSettings = {
      ...draftSettings,
      [key]: savedSettings[key],
    };
    const candidateCheck = checkScoreSettings(candidate);
    if (!candidateCheck.ok) {
      rows.push({
        key,
        label: SETTING_LABELS[key],
        savedValue: savedSettings[key],
        draftValue: draftSettings[key],
        status: "invalid-order",
        candidate,
        score: null,
        displayChanged: null,
        levelChanged: null,
        effectChanged: null,
        rawScoreChanged: null,
        maskedByRounding: false,
        problems: candidateCheck.problems,
      });
      continue;
    }

    const score = scoreWithSettings(loadInput, candidateCheck.settings);
    const displayChanged = score.display !== draftScore.display;
    const levelChanged = score.level !== draftScore.level;
    const effectChanged = displayChanged || levelChanged;
    const rawScoreChanged =
      score.rawScore !== null &&
      draftScore.rawScore !== null &&
      score.rawScore !== draftScore.rawScore;
    const maskedByRounding = rawScoreChanged && !effectChanged;

    rows.push({
      key,
      label: SETTING_LABELS[key],
      savedValue: savedSettings[key],
      draftValue: draftSettings[key],
      status: "evaluated",
      candidate,
      score,
      displayChanged,
      levelChanged,
      effectChanged,
      rawScoreChanged,
      maskedByRounding,
      problems: [],
    });
  }

  const restoringDefaults = SETTING_KEYS.every(
    (key) => draftSettings[key] === DEFAULT_SCORE_SETTINGS[key],
  );
  const unknownCapacity =
    savedScore.level === null || draftScore.level === null;
  const scoreChanged =
    savedScore.display !== draftScore.display ||
    savedScore.level !== draftScore.level;

  return {
    valid: true,
    savedSettings: { ...savedSettings },
    draftSettings: { ...draftSettings },
    savedScore,
    draftScore,
    changedFields,
    hasChanges: changedFields.length > 0,
    restoringDefaults,
    unknownCapacity,
    scoreChanged,
    rows,
    problems: [],
  };
}

function levelName(level: LoadScore["level"]): string {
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

function scoreLabel(score: LoadScore): string {
  return `${score.display} — ${levelName(score.level)}`;
}

function effectLabel(
  row: ScoreSettingsSingleEditRow,
  unknownCapacity: boolean,
): string {
  if (row.status === "invalid-order") {
    return "Breaks ascending order";
  }
  if (unknownCapacity || row.score.level === null) {
    return "Unknown capacity";
  }
  if (row.displayChanged && row.levelChanged) {
    return "Changes score and level";
  }
  if (row.levelChanged) {
    return "Changes level";
  }
  if (row.displayChanged) {
    return "Changes score";
  }
  if (row.maskedByRounding) {
    return "Masked by rounding";
  }
  return "No displayed change";
}

export function scoreSettingsSingleEditEffectsSection(
  saved: unknown,
  draft: ActionValues,
  loadInput: Omit<LoadScoreInput, "multiplier">,
): ViewNode {
  const result = scoreSettingsSingleEditEffects(saved, draft, loadInput);
  const body: ViewNode[] = [el("h2", {}, "Single-edit effects for this load")];

  if (!result.valid) {
    body.push(
      el(
        "ul",
        { class: "error", role: "alert" },
        ...result.problems.map((problem) => el("li", {}, problem)),
      ),
    );
    return el(
      "section",
      { "aria-label": "Single-edit score setting effects" },
      ...body,
    );
  }

  const notes: string[] = [
    `Saved settings: ${scoreLabel(result.savedScore)}.`,
    `Full draft: ${scoreLabel(result.draftScore)}.`,
  ];
  if (!result.hasChanges) {
    notes.push("No edits in draft.");
  } else if (result.restoringDefaults) {
    notes.push("This draft restores all defaults.");
  }
  if (result.unknownCapacity) {
    notes.push(
      "Context capacity is unknown, so individual edits cannot produce a score.",
    );
  }
  body.push(el("p", {}, notes.join(" ")));

  if (result.rows.length > 0) {
    const fullDraftText = scoreLabel(result.draftScore);
    body.push(
      el(
        "p",
        {},
        "Read-only help: each row reverts one field at a time to its saved value without saving or changing the draft.",
      ),
      el(
        "table",
        {},
        el(
          "thead",
          {},
          el(
            "tr",
            {},
            el("th", { scope: "col" }, "Reverted field"),
            el("th", { scope: "col" }, "Draft → Saved"),
            el("th", { scope: "col" }, "Without this edit"),
            el("th", { scope: "col" }, "Full draft"),
            el("th", { scope: "col" }, "Effect"),
          ),
        ),
        el(
          "tbody",
          {},
          ...result.rows.map((row) =>
            el(
              "tr",
              {},
              el("th", { scope: "row" }, row.label),
              el(
                "td",
                {},
                `${plainDecimal(row.draftValue)} → ${plainDecimal(row.savedValue)}`,
              ),
              el(
                "td",
                {},
                row.status === "invalid-order"
                  ? `Invalid order (not sorted or repaired): ${row.problems.join(" ")}`
                  : scoreLabel(row.score),
              ),
              el("td", {}, fullDraftText),
              el("td", {}, effectLabel(row, result.unknownCapacity)),
            ),
          ),
        ),
      ),
    );
  }

  return el(
    "section",
    { "aria-label": "Single-edit score setting effects" },
    ...body,
  );
}

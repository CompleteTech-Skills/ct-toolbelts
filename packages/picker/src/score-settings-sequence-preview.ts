import type {
  LoadItem,
  LoadScore,
  LoadScoreInput,
  LoadScoreLevel,
} from "../../core/src/load-score.ts";
import { calculateLoadScoreSequence } from "../../core/src/score-load-sequence.ts";
import {
  checkScoreSettings,
  scoreLevelForDisplayedScore,
  type ScoreSettings,
  type SettingsCheck,
} from "../../core/src/score-settings.ts";
import { el, type ViewNode } from "./picker-view.ts";

export type LoadScoreSequencePreviewInput = {
  /** The existing score input and the single measurement used for every step. */
  initial: Omit<LoadScoreInput, "multiplier">;
  /** Ordered additions. Each group is scored together as one step. */
  groups: readonly (readonly LoadItem[])[];
};

export type WarningLevelKey = "warning" | "slowDown" | "strongWarning";

export type FirstPointStatus =
  "already-reached" | "reached" | "never-reached" | "unknown";

export type FirstPoint = {
  readonly status: FirstPointStatus;
  readonly step: number | null;
  readonly score: LoadScore | null;
};

export type SequenceSettingsResult = {
  readonly settings: ScoreSettings;
  readonly initial: LoadScore;
  readonly steps: readonly {
    readonly step: number;
    readonly score: LoadScore;
  }[];
  readonly firstReached: Readonly<Record<WarningLevelKey, number | null>>;
};

export type LevelComparisonRow = {
  readonly key: WarningLevelKey;
  readonly level: Exclude<LoadScoreLevel, "good">;
  readonly label: string;
  readonly saved: FirstPoint;
  readonly draft: FirstPoint;
  readonly changed: boolean;
  readonly stepShift: number | null;
};

export type StepComparisonRow = {
  readonly step: number;
  readonly saved: LoadScore;
  readonly draft: LoadScore;
  readonly levelChanged: boolean;
};

export type ConfirmationStatus = "required" | "not-required" | "unavailable";

export type ConfirmationComparison = {
  readonly saved: ConfirmationStatus;
  readonly draft: ConfirmationStatus;
  readonly comparison:
    "both" | "saved-only" | "draft-only" | "neither" | "unavailable";
};

export type ConfirmationRange = ConfirmationComparison & {
  readonly firstStep: number;
  readonly lastStep: number;
};

export type ScoreSettingsSequencePreview =
  | {
      readonly valid: true;
      readonly readOnly: true;
      readonly saved: SequenceSettingsResult;
      readonly draft: SequenceSettingsResult;
      readonly levels: readonly LevelComparisonRow[];
      readonly steps: readonly StepComparisonRow[];
      readonly initialConfirmation: ConfirmationComparison;
      readonly confirmationRanges: readonly ConfirmationRange[];
      readonly problems: [];
    }
  | {
      readonly valid: false;
      readonly readOnly: true;
      readonly saved: null;
      readonly draft: null;
      readonly levels: [];
      readonly steps: [];
      readonly initialConfirmation: null;
      readonly confirmationRanges: [];
      readonly problems: string[];
    };

const LEVEL_RANK: Readonly<Record<LoadScoreLevel, number>> = {
  good: 0,
  warning: 1,
  "slow-down": 2,
  "strong-warning": 3,
};

const WARNING_LEVELS: readonly {
  key: WarningLevelKey;
  level: Exclude<LoadScoreLevel, "good">;
  label: string;
  rank: number;
}[] = [
  { key: "warning", level: "warning", label: "Warning", rank: 1 },
  { key: "slowDown", level: "slow-down", label: "Slow down", rank: 2 },
  {
    key: "strongWarning",
    level: "strong-warning",
    label: "Strong warning",
    rank: 3,
  },
];

function checkLabeled(value: unknown, label: string): SettingsCheck {
  const result = checkScoreSettings(value);
  return result.ok
    ? result
    : {
        ok: false,
        problems: result.problems.map((problem) => `${label}: ${problem}`),
      };
}

/** Scores a fixed-measurement sequence and applies validated custom levels. */
function scoreSequenceWithSettings(
  sequence: LoadScoreSequencePreviewInput,
  settings: ScoreSettings,
): SequenceSettingsResult {
  const calculated = calculateLoadScoreSequence({
    ...sequence,
    initial: { ...sequence.initial, multiplier: settings.multiplier },
  });
  const applySettings = (score: LoadScore): LoadScore =>
    score.level === null
      ? score
      : {
          ...score,
          level: scoreLevelForDisplayedScore(score.display, settings),
        };

  const initial = applySettings(calculated.initial);
  const firstReached: Record<WarningLevelKey, number | null> = {
    warning: null,
    slowDown: null,
    strongWarning: null,
  };

  const recordReached = (level: LoadScore["level"], step: number) => {
    if (level === null) return;
    const rank = LEVEL_RANK[level];
    for (const entry of WARNING_LEVELS) {
      if (rank >= entry.rank && firstReached[entry.key] === null) {
        firstReached[entry.key] = step;
      }
    }
  };

  recordReached(initial.level, 0);
  const steps = calculated.steps.map(({ step, score: rawScore }) => {
    const score = applySettings(rawScore);
    recordReached(score.level, step);
    return { step, score };
  });

  return {
    settings: { ...settings },
    initial,
    steps,
    firstReached,
  };
}

function firstPointForLevel(
  result: SequenceSettingsResult,
  key: WarningLevelKey,
): FirstPoint {
  const unknown =
    result.initial.level === null ||
    result.steps.some(({ score }) => score.level === null);
  const step = result.firstReached[key];

  if (step === null) {
    return {
      status: unknown ? "unknown" : "never-reached",
      step: null,
      score: null,
    };
  }

  const score =
    step === 0 ? result.initial : (result.steps[step - 1]?.score ?? null);

  return {
    status: step === 0 ? "already-reached" : "reached",
    step,
    score,
  };
}

function confirmationStatus(level: LoadScoreLevel | null): ConfirmationStatus {
  if (level === null) return "unavailable";
  return level === "strong-warning" ? "required" : "not-required";
}

function confirmationComparison(
  savedLevel: LoadScoreLevel | null,
  draftLevel: LoadScoreLevel | null,
): ConfirmationComparison {
  const saved = confirmationStatus(savedLevel);
  const draft = confirmationStatus(draftLevel);
  let comparison: ConfirmationComparison["comparison"];
  if (saved === "unavailable" || draft === "unavailable") {
    comparison = "unavailable";
  } else if (saved === "required" && draft === "required") {
    comparison = "both";
  } else if (saved === "required") {
    comparison = "saved-only";
  } else if (draft === "required") {
    comparison = "draft-only";
  } else {
    comparison = "neither";
  }
  return { saved, draft, comparison };
}

function confirmationRanges(
  steps: readonly StepComparisonRow[],
): ConfirmationRange[] {
  const ranges: ConfirmationRange[] = [];
  for (const step of steps) {
    const current = confirmationComparison(step.saved.level, step.draft.level);
    const previous = ranges.at(-1);
    if (
      previous &&
      previous.lastStep + 1 === step.step &&
      previous.saved === current.saved &&
      previous.draft === current.draft
    ) {
      ranges[ranges.length - 1] = { ...previous, lastStep: step.step };
    } else {
      ranges.push({ firstStep: step.step, lastStep: step.step, ...current });
    }
  }
  return ranges;
}

export function previewScoreSettingsSequence(
  saved: unknown,
  draft: unknown,
  sequence: LoadScoreSequencePreviewInput,
): ScoreSettingsSequencePreview {
  const savedCheck = checkLabeled(saved, "Saved settings");
  const draftCheck = checkLabeled(draft, "Draft settings");

  if (!savedCheck.ok || !draftCheck.ok) {
    return {
      valid: false,
      readOnly: true,
      saved: null,
      draft: null,
      levels: [],
      steps: [],
      initialConfirmation: null,
      confirmationRanges: [],
      problems: [
        ...(savedCheck.ok ? [] : savedCheck.problems),
        ...(draftCheck.ok ? [] : draftCheck.problems),
      ],
    };
  }

  const savedResult = scoreSequenceWithSettings(sequence, savedCheck.settings);
  const draftResult = scoreSequenceWithSettings(sequence, draftCheck.settings);

  const levels: LevelComparisonRow[] = WARNING_LEVELS.map(
    ({ key, level, label }) => {
      const savedPoint = firstPointForLevel(savedResult, key);
      const draftPoint = firstPointForLevel(draftResult, key);
      const changed =
        savedPoint.status !== draftPoint.status ||
        savedPoint.step !== draftPoint.step;
      const stepShift =
        savedPoint.step !== null && draftPoint.step !== null
          ? draftPoint.step - savedPoint.step
          : null;
      return {
        key,
        level,
        label,
        saved: savedPoint,
        draft: draftPoint,
        changed,
        stepShift,
      };
    },
  );

  const steps: StepComparisonRow[] = savedResult.steps.map(
    (savedStep, index) => {
      const draftStep = draftResult.steps[index];
      return {
        step: savedStep.step,
        saved: savedStep.score,
        draft: draftStep.score,
        levelChanged: savedStep.score.level !== draftStep.score.level,
      };
    },
  );

  return {
    valid: true,
    readOnly: true,
    saved: savedResult,
    draft: draftResult,
    levels,
    steps,
    initialConfirmation: confirmationComparison(
      savedResult.initial.level,
      draftResult.initial.level,
    ),
    confirmationRanges: confirmationRanges(steps),
    problems: [],
  };
}

function formatFirstPoint(point: FirstPoint): string {
  switch (point.status) {
    case "already-reached":
      return point.score
        ? `Already reached (initial, ${point.score.display})`
        : "Already reached (initial)";
    case "reached":
      return point.score
        ? `Group ${point.step} (${point.score.display})`
        : `Group ${point.step}`;
    case "never-reached":
      return "Never reached";
    case "unknown":
      return "Unknown";
  }
}

function formatChange(row: LevelComparisonRow): string {
  if (!row.changed) return "No change";
  if (row.saved.status === "unknown" || row.draft.status === "unknown") {
    return "Unknown";
  }
  if (row.stepShift !== null) {
    const abs = Math.abs(row.stepShift);
    const unit = abs === 1 ? "group" : "groups";
    return row.stepShift < 0
      ? `Earlier by ${abs} ${unit}`
      : `Later by ${abs} ${unit}`;
  }
  if (row.saved.step === null && row.draft.step !== null) {
    return row.draft.step === 0
      ? "Now already reached"
      : `Now reached at group ${row.draft.step}`;
  }
  return "No longer reached";
}

export function scoreSettingsSequencePreviewSection(
  saved: unknown,
  draft: unknown,
  sequence: LoadScoreSequencePreviewInput,
): ViewNode {
  const preview = previewScoreSettingsSequence(saved, draft, sequence);
  const body: ViewNode[] = [
    el("h2", {}, "Preview warning points for proposed settings"),
  ];

  if (!preview.valid) {
    body.push(
      el(
        "ul",
        { class: "error", role: "alert" },
        ...preview.problems.map((problem) => el("li", {}, problem)),
      ),
    );
    return el(
      "section",
      { "aria-label": "Score settings sequence preview" },
      ...body,
    );
  }

  body.push(
    el("h3", {}, "Starting state"),
    el(
      "p",
      {},
      `Saved settings: ${preview.initialConfirmation.saved}. Draft settings: ${preview.initialConfirmation.draft}. Comparison: ${preview.initialConfirmation.comparison}.`,
    ),
    el("h3", {}, "Proposed steps"),
    el(
      "table",
      {},
      el(
        "thead",
        {},
        el(
          "tr",
          {},
          el("th", { scope: "col" }, "Confirmation range"),
          el("th", { scope: "col" }, "Saved settings"),
          el("th", { scope: "col" }, "Draft settings"),
          el("th", { scope: "col" }, "Comparison"),
        ),
      ),
      el(
        "tbody",
        {},
        ...preview.confirmationRanges.map((range) =>
          el(
            "tr",
            {},
            el(
              "th",
              { scope: "row" },
              range.firstStep === range.lastStep
                ? `Group ${range.firstStep}`
                : `Groups ${range.firstStep}–${range.lastStep}`,
            ),
            el("td", {}, range.saved),
            el("td", {}, range.draft),
            el("td", {}, range.comparison),
          ),
        ),
      ),
    ),
    el("h3", {}, "First warning point by level"),
    el(
      "table",
      {},
      el(
        "thead",
        {},
        el(
          "tr",
          {},
          el("th", { scope: "col" }, "Warning level"),
          el("th", { scope: "col" }, "Saved settings"),
          el("th", { scope: "col" }, "Draft settings"),
          el("th", { scope: "col" }, "Change"),
        ),
      ),
      el(
        "tbody",
        {},
        ...preview.levels.map((row) =>
          el(
            "tr",
            {},
            el("th", { scope: "row" }, row.label),
            el("td", {}, formatFirstPoint(row.saved)),
            el("td", {}, formatFirstPoint(row.draft)),
            el("td", {}, formatChange(row)),
          ),
        ),
      ),
    ),
  );

  return el(
    "section",
    { "aria-label": "Score settings sequence preview" },
    ...body,
  );
}

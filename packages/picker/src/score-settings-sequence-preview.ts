import type {
  LoadItem,
  LoadScore,
  LoadScoreInput,
  LoadScoreLevel,
} from "../../core/src/load-score.ts";
import {
  checkScoreSettings,
  scoreWithSettings,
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

export type ScoreSettingsSequencePreview =
  | {
      readonly valid: true;
      readonly readOnly: true;
      readonly saved: SequenceSettingsResult;
      readonly draft: SequenceSettingsResult;
      readonly levels: readonly LevelComparisonRow[];
      readonly steps: readonly StepComparisonRow[];
      readonly problems: [];
    }
  | {
      readonly valid: false;
      readonly readOnly: true;
      readonly saved: null;
      readonly draft: null;
      readonly levels: [];
      readonly steps: [];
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

/**
 * Scores ordered additions against one fixed context measurement using
 * scoreWithSettings. Added groups never become measured residents.
 */
function scoreSequenceWithSettings(
  sequence: LoadScoreSequencePreviewInput,
  settings: ScoreSettings,
): SequenceSettingsResult {
  const initial = scoreWithSettings(sequence.initial, settings);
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
  const items: LoadItem[] = sequence.initial.items.map((item) => ({ ...item }));
  const steps = sequence.groups.map((group, index) => {
    // Additions occur after the context measurement, so they cannot increase
    // the measured resident portion of freeContext.
    items.push(...group.map((item) => ({ ...item, resident: false })));
    const score = scoreWithSettings({ ...sequence.initial, items }, settings);
    recordReached(score.level, index + 1);
    return { step: index + 1, score };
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

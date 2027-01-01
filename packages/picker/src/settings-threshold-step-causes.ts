import {
  DEFAULT_SCORE_SETTINGS,
  checkScoreSettings,
  type ScoreSettings,
  type SettingsCheck,
} from "../../core/src/score-settings.ts";
import type { LoadScoreLevel } from "../../core/src/load-score.ts";
import { el, type ViewNode } from "./picker-view.ts";
import {
  previewScoreSettingsSequence,
  type FirstPoint,
  type LoadScoreSequencePreviewInput,
  type WarningLevelKey,
} from "./score-settings-sequence-preview.ts";

export type ThresholdStepCause =
  | "unchanged"
  | "multiplier-only"
  | "limit-only"
  | "combined"
  | "both"
  | "combined-only"
  | "cancelled"
  | "unknown";

export type ThresholdStepCauseRow = {
  readonly key: WarningLevelKey;
  readonly level: Exclude<LoadScoreLevel, "good">;
  readonly label: string;
  readonly savedLimit: number;
  readonly draftLimit: number;
  readonly limitChanged: boolean;
  readonly saved: FirstPoint;
  readonly multiplierOnly: FirstPoint;
  readonly limitOnly: FirstPoint;
  readonly combined: FirstPoint;
  readonly multiplierMoved: boolean;
  readonly limitMoved: boolean;
  readonly combinedMoved: boolean;
  readonly multiplierShift: number | null;
  readonly limitShift: number | null;
  readonly combinedShift: number | null;
  readonly cause: ThresholdStepCause;
  readonly explanation: string;
};

export type SettingsThresholdStepCauses =
  | {
      readonly valid: true;
      readonly readOnly: true;
      readonly savedSettings: ScoreSettings;
      readonly multiplierOnlySettings: ScoreSettings;
      readonly limitOnlySettings: ScoreSettings;
      readonly combinedSettings: ScoreSettings;
      readonly restoringDefaults: boolean;
      readonly multiplierChanged: boolean;
      readonly limitsChanged: boolean;
      readonly hasChanges: boolean;
      readonly levels: readonly ThresholdStepCauseRow[];
      readonly problems: [];
    }
  | {
      readonly valid: false;
      readonly readOnly: true;
      readonly savedSettings: null;
      readonly multiplierOnlySettings: null;
      readonly limitOnlySettings: null;
      readonly combinedSettings: null;
      readonly restoringDefaults: false;
      readonly multiplierChanged: false;
      readonly limitsChanged: false;
      readonly hasChanges: false;
      readonly levels: [];
      readonly problems: string[];
    };

const LIMIT_KEYS: readonly WarningLevelKey[] = [
  "warning",
  "slowDown",
  "strongWarning",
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

function pointChanged(a: FirstPoint, b: FirstPoint): boolean {
  return a.status !== b.status || a.step !== b.step;
}

function computeShift(base: FirstPoint, next: FirstPoint): number | null {
  return base.step !== null && next.step !== null
    ? next.step - base.step
    : null;
}

function isDefaultSettings(settings: ScoreSettings): boolean {
  return (
    settings.warning === DEFAULT_SCORE_SETTINGS.warning &&
    settings.slowDown === DEFAULT_SCORE_SETTINGS.slowDown &&
    settings.strongWarning === DEFAULT_SCORE_SETTINGS.strongWarning &&
    settings.multiplier === DEFAULT_SCORE_SETTINGS.multiplier
  );
}

function classifyCause(
  points: readonly FirstPoint[],
  multiplierOnly: FirstPoint,
  limitOnly: FirstPoint,
  combined: FirstPoint,
  multiplierMoved: boolean,
  limitMoved: boolean,
  combinedMoved: boolean,
): ThresholdStepCause {
  if (points.some((point) => point.status === "unknown")) {
    return "unknown";
  }
  if (!combinedMoved) {
    if (multiplierMoved || limitMoved) return "cancelled";
    return "unchanged";
  }
  if (!multiplierMoved && !limitMoved) {
    return "combined-only";
  }
  if (multiplierMoved && !limitMoved) {
    return pointChanged(multiplierOnly, combined)
      ? "combined"
      : "multiplier-only";
  }
  if (!multiplierMoved && limitMoved) {
    return pointChanged(limitOnly, combined) ? "combined" : "limit-only";
  }
  return "both";
}

function formatPointShort(point: FirstPoint): string {
  switch (point.status) {
    case "already-reached":
      return point.score
        ? `already reached at start (${point.score.display})`
        : "already reached at start";
    case "reached":
      return point.score
        ? `group ${point.step} (${point.score.display})`
        : `group ${point.step}`;
    case "never-reached":
      return "never reached";
    case "unknown":
      return "unknown (capacity unavailable)";
  }
}

function formatPointLocation(point: FirstPoint): string {
  switch (point.status) {
    case "already-reached":
      return "already reached at start";
    case "reached":
      return `group ${point.step}`;
    case "never-reached":
      return "never reached";
    case "unknown":
      return "unknown (capacity unavailable)";
  }
}

function formatPointCell(point: FirstPoint): string {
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
      return "Unknown (capacity unavailable)";
  }
}

function causeLabel(cause: ThresholdStepCause): string {
  switch (cause) {
    case "unchanged":
      return "No change";
    case "multiplier-only":
      return "Multiplier edit";
    case "limit-only":
      return "Limit edit";
    case "combined":
      return "Combined interaction";
    case "both":
      return "Both edits";
    case "combined-only":
      return "Combined edits only";
    case "cancelled":
      return "Edits cancel";
    case "unknown":
      return "Unknown";
  }
}

function explainRow(
  cause: ThresholdStepCause,
  saved: FirstPoint,
  multiplierOnly: FirstPoint,
  limitOnly: FirstPoint,
  combined: FirstPoint,
  multiplierMoved: boolean,
  limitMoved: boolean,
): string {
  const savedText = formatPointShort(saved);
  const multText = formatPointShort(multiplierOnly);
  const limitText = formatPointShort(limitOnly);
  const combinedText = formatPointShort(combined);

  switch (cause) {
    case "unknown":
      return "Context capacity is unknown, so the first crossing cannot be compared.";
    case "unchanged":
      return `First crossing stays at ${formatPointLocation(saved)} under saved settings, each single edit, and the combined draft. Displayed scores: saved ${saved.score?.display ?? "unavailable"}, multiplier only ${multiplierOnly.score?.display ?? "unavailable"}, limits only ${limitOnly.score?.display ?? "unavailable"}, combined ${combined.score?.display ?? "unavailable"}.`;
    case "combined-only":
      return `Neither the multiplier edit nor the limit edit moves the first crossing on its own (stays ${formatPointLocation(saved)}), but together they move it to ${combinedText}.`;
    case "cancelled":
      if (multiplierMoved && limitMoved) {
        return `Multiplier alone moves it to ${multText} and limits alone move it to ${limitText}, but together they cancel and keep it at ${formatPointLocation(saved)} (saved ${saved.score?.display ?? "unavailable"}, combined ${combined.score?.display ?? "unavailable"}).`;
      }
      if (multiplierMoved) {
        return `Multiplier alone moves it to ${multText}, but with the limit edit it returns to ${formatPointLocation(saved)} (saved ${saved.score?.display ?? "unavailable"}, combined ${combined.score?.display ?? "unavailable"}).`;
      }
      return `Limits alone move it to ${limitText}, but with the multiplier edit it returns to ${formatPointLocation(saved)} (saved ${saved.score?.display ?? "unavailable"}, combined ${combined.score?.display ?? "unavailable"}).`;
    case "multiplier-only":
      return `Multiplier edit alone moves it from ${savedText} to ${multText}; limits alone keep it ${limitText}.`;
    case "limit-only":
      return `Limit edit alone moves it from ${savedText} to ${limitText}; multiplier alone keeps it ${multText}.`;
    case "combined":
      if (!multiplierMoved && limitMoved) {
        return `Limits alone move it to ${limitText} and the multiplier edit alone keeps it ${multText}, but together they move it to ${combinedText}.`;
      }
      return `The multiplier edit alone moves it to ${multText} and limits alone keep it ${limitText}, but together they move it to ${combinedText}.`;
    case "both":
      return `Multiplier alone moves it to ${multText}, limits alone move it to ${limitText}, and together they place it at ${combinedText}.`;
  }
}

/**
 * Compares saved settings, multiplier-only edits, limit-only edits, and the
 * combined draft against the same ordered groups in the sequence preview.
 * Read-only: validates inputs without mutating them or writing preferences.
 */
export function explainSettingsThresholdStepCauses(
  saved: unknown,
  draft: unknown,
  sequence: LoadScoreSequencePreviewInput,
): SettingsThresholdStepCauses {
  const savedCheck = checkLabeled(saved, "Saved settings");
  const draftCheck = checkLabeled(draft, "Draft settings");

  if (!savedCheck.ok || !draftCheck.ok) {
    return {
      valid: false,
      readOnly: true,
      savedSettings: null,
      multiplierOnlySettings: null,
      limitOnlySettings: null,
      combinedSettings: null,
      restoringDefaults: false,
      multiplierChanged: false,
      limitsChanged: false,
      hasChanges: false,
      levels: [],
      problems: [
        ...(savedCheck.ok ? [] : savedCheck.problems),
        ...(draftCheck.ok ? [] : draftCheck.problems),
      ],
    };
  }

  const savedSettings: ScoreSettings = { ...savedCheck.settings };
  const combinedSettings: ScoreSettings = { ...draftCheck.settings };
  const multiplierOnlySettings: ScoreSettings = {
    warning: savedSettings.warning,
    slowDown: savedSettings.slowDown,
    strongWarning: savedSettings.strongWarning,
    multiplier: combinedSettings.multiplier,
  };
  const limitOnlySettings: ScoreSettings = {
    warning: combinedSettings.warning,
    slowDown: combinedSettings.slowDown,
    strongWarning: combinedSettings.strongWarning,
    multiplier: savedSettings.multiplier,
  };

  const multiplierPreview = previewScoreSettingsSequence(
    savedSettings,
    multiplierOnlySettings,
    sequence,
  );
  const limitPreview = previewScoreSettingsSequence(
    savedSettings,
    limitOnlySettings,
    sequence,
  );
  const combinedPreview = previewScoreSettingsSequence(
    savedSettings,
    combinedSettings,
    sequence,
  );

  if (
    !multiplierPreview.valid ||
    !limitPreview.valid ||
    !combinedPreview.valid
  ) {
    return {
      valid: false,
      readOnly: true,
      savedSettings: null,
      multiplierOnlySettings: null,
      limitOnlySettings: null,
      combinedSettings: null,
      restoringDefaults: false,
      multiplierChanged: false,
      limitsChanged: false,
      hasChanges: false,
      levels: [],
      problems: [
        ...(multiplierPreview.valid ? [] : multiplierPreview.problems),
        ...(limitPreview.valid ? [] : limitPreview.problems),
        ...(combinedPreview.valid ? [] : combinedPreview.problems),
      ],
    };
  }

  const multiplierChanged =
    combinedSettings.multiplier !== savedSettings.multiplier;
  const limitsChanged = LIMIT_KEYS.some(
    (key) => combinedSettings[key] !== savedSettings[key],
  );
  const hasChanges = multiplierChanged || limitsChanged;
  const restoringDefaults = isDefaultSettings(combinedSettings);

  const levels: ThresholdStepCauseRow[] = combinedPreview.levels.map(
    (combinedRow, index) => {
      const savedPoint = combinedRow.saved;
      const multiplierPoint = multiplierPreview.levels[index].draft;
      const limitPoint = limitPreview.levels[index].draft;
      const combinedPoint = combinedRow.draft;

      const multiplierMoved = pointChanged(savedPoint, multiplierPoint);
      const limitMoved = pointChanged(savedPoint, limitPoint);
      const combinedMoved = pointChanged(savedPoint, combinedPoint);

      const cause = classifyCause(
        [savedPoint, multiplierPoint, limitPoint, combinedPoint],
        multiplierPoint,
        limitPoint,
        combinedPoint,
        multiplierMoved,
        limitMoved,
        combinedMoved,
      );

      return {
        key: combinedRow.key,
        level: combinedRow.level,
        label: combinedRow.label,
        savedLimit: savedSettings[combinedRow.key],
        draftLimit: combinedSettings[combinedRow.key],
        limitChanged:
          combinedSettings[combinedRow.key] !== savedSettings[combinedRow.key],
        saved: savedPoint,
        multiplierOnly: multiplierPoint,
        limitOnly: limitPoint,
        combined: combinedPoint,
        multiplierMoved,
        limitMoved,
        combinedMoved,
        multiplierShift: computeShift(savedPoint, multiplierPoint),
        limitShift: computeShift(savedPoint, limitPoint),
        combinedShift: computeShift(savedPoint, combinedPoint),
        cause,
        explanation: explainRow(
          cause,
          savedPoint,
          multiplierPoint,
          limitPoint,
          combinedPoint,
          multiplierMoved,
          limitMoved,
        ),
      };
    },
  );

  return {
    valid: true,
    readOnly: true,
    savedSettings,
    multiplierOnlySettings,
    limitOnlySettings,
    combinedSettings,
    restoringDefaults,
    multiplierChanged,
    limitsChanged,
    hasChanges,
    levels,
    problems: [],
  };
}

export function settingsThresholdStepCausesSection(
  saved: unknown,
  draft: unknown,
  sequence: LoadScoreSequencePreviewInput,
): ViewNode {
  const result = explainSettingsThresholdStepCauses(saved, draft, sequence);
  const body: ViewNode[] = [
    el("h2", {}, "Why draft settings change first warning points"),
  ];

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
      { "aria-label": "Settings threshold step causes" },
      ...body,
    );
  }

  const notes = [
    "Read-only comparison against the same ordered groups. Nothing is saved or changed.",
  ];
  if (!result.hasChanges) {
    notes.push("Draft matches saved settings.");
  } else if (result.restoringDefaults) {
    notes.push("This draft restores all default settings.");
  }

  body.push(
    el("p", {}, notes.join(" ")),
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
          el("th", { scope: "col" }, "Saved"),
          el("th", { scope: "col" }, "Multiplier only"),
          el("th", { scope: "col" }, "Limits only"),
          el("th", { scope: "col" }, "Combined"),
          el("th", { scope: "col" }, "Cause"),
          el("th", { scope: "col" }, "Why"),
        ),
      ),
      el(
        "tbody",
        {},
        ...result.levels.map((row) =>
          el(
            "tr",
            {},
            el("th", { scope: "row" }, row.label),
            el("td", {}, formatPointCell(row.saved)),
            el("td", {}, formatPointCell(row.multiplierOnly)),
            el("td", {}, formatPointCell(row.limitOnly)),
            el("td", {}, formatPointCell(row.combined)),
            el("td", {}, causeLabel(row.cause)),
            el("td", {}, row.explanation),
          ),
        ),
      ),
    ),
  );

  return el(
    "section",
    { "aria-label": "Settings threshold step causes" },
    ...body,
  );
}

import type {
  LoadItem,
  LoadScore,
  LoadScoreInput,
} from "../../core/src/load-score.ts";
import {
  DEFAULT_SCORE_SETTINGS,
  checkScoreSettings,
  scoreWithSettings,
  type ScoreSettings,
} from "../../core/src/score-settings.ts";

export type CrossSessionSettingKey =
  "warning" | "slowDown" | "strongWarning" | "multiplier";

export type CrossSessionKind = "start-of-session" | "mid-session";

export type CapacityBasis = "exact" | "estimated" | "unavailable";

export type SettingsEditKind = "none" | "multiplier" | "threshold" | "mixed";

export type CrossSessionSnapshot = {
  label: string;
  totalContext?: number;
  freeContext?: number;
  residentTokens?: number;
  residentCount?: number;
  /** Set true when the supplied capacity is estimated rather than measured. */
  estimated?: boolean;
};

export type CrossSessionEntry = {
  kind: CrossSessionKind;
  label: string;
  capacityBasis: CapacityBasis;
  capacityLabel: string;
  before: LoadScore;
  after: LoadScore;
  restoredDefault: LoadScore;
  displayChanged: boolean;
  levelChanged: boolean;
  onlyLevelChanged: boolean;
  defaultDisplayChanged: boolean;
  defaultLevelChanged: boolean;
  explanation: string;
};

export type SettingsCrossSessionPreview =
  | {
      valid: true;
      readOnly: true;
      currentSettings: ScoreSettings;
      proposedSettings: ScoreSettings;
      defaultSettings: ScoreSettings;
      changedKeys: CrossSessionSettingKey[];
      editKind: SettingsEditKind;
      startOfSession: CrossSessionEntry;
      midSession: CrossSessionEntry;
      changedLevels: CrossSessionKind[];
      defaultChangedLevels: CrossSessionKind[];
      differsAcrossSessions: boolean;
      whyDifferent: string;
      problems: [];
    }
  | {
      valid: false;
      readOnly: true;
      changedKeys: [];
      changedLevels: [];
      defaultChangedLevels: [];
      problems: string[];
    };

const SETTING_KEYS: readonly CrossSessionSettingKey[] = [
  "warning",
  "slowDown",
  "strongWarning",
  "multiplier",
];

function classifyEdit(
  current: ScoreSettings,
  proposed: ScoreSettings,
): { changedKeys: CrossSessionSettingKey[]; editKind: SettingsEditKind } {
  const changedKeys = SETTING_KEYS.filter(
    (key) => current[key] !== proposed[key],
  );
  if (changedKeys.length === 0) {
    return { changedKeys, editKind: "none" };
  }
  const hasMultiplier = changedKeys.includes("multiplier");
  const hasThreshold = changedKeys.some((key) => key !== "multiplier");
  const editKind: SettingsEditKind =
    hasMultiplier && hasThreshold
      ? "mixed"
      : hasMultiplier
        ? "multiplier"
        : "threshold";
  return { changedKeys, editKind };
}

function toScoreInput(
  items: readonly LoadItem[],
  snapshot: CrossSessionSnapshot,
): Omit<LoadScoreInput, "multiplier"> {
  const input: Omit<LoadScoreInput, "multiplier"> = { items };
  if (snapshot.totalContext !== undefined) {
    input.totalContext = snapshot.totalContext;
  }
  if (snapshot.freeContext !== undefined) {
    input.freeContext = snapshot.freeContext;
  }
  if (snapshot.residentTokens !== undefined) {
    input.residentTokens = snapshot.residentTokens;
  }
  if (snapshot.residentCount !== undefined) {
    input.residentCount = snapshot.residentCount;
  }
  return input;
}

function resolveCapacityBasis(
  snapshot: CrossSessionSnapshot,
  score: LoadScore,
): CapacityBasis {
  if (
    score.level === null ||
    score.contextCapacity === null ||
    score.contextCapacity === 0
  ) {
    return "unavailable";
  }
  return snapshot.estimated ? "estimated" : "exact";
}

function capacityBasisLabel(basis: CapacityBasis): string {
  switch (basis) {
    case "estimated":
      return "Estimated capacity";
    case "unavailable":
      return "Capacity unavailable";
    case "exact":
      return "Exact capacity";
  }
}

function describeLevel(level: LoadScore["level"]): string {
  switch (level) {
    case "good":
      return "good";
    case "warning":
      return "warning";
    case "slow-down":
      return "slow-down";
    case "strong-warning":
      return "strong-warning";
    case null:
      return "unknown";
  }
}

function explainSession(
  label: string,
  capacityBasis: CapacityBasis,
  before: LoadScore,
  after: LoadScore,
  displayChanged: boolean,
  levelChanged: boolean,
  onlyLevelChanged: boolean,
): string {
  const prefix =
    capacityBasis === "unavailable"
      ? `${label} (${capacityBasisLabel(capacityBasis)}): capacity is unavailable, so the score stays unknown.`
      : capacityBasis === "estimated"
        ? `${label} (${capacityBasisLabel(capacityBasis)} — treat result as estimated):`
        : `${label}:`;

  if (capacityBasis === "unavailable") {
    return prefix;
  }
  if (onlyLevelChanged) {
    return `${prefix} level changes from ${describeLevel(before.level)} to ${describeLevel(after.level)} without changing the number (${after.display}).`;
  }
  if (levelChanged && displayChanged) {
    return `${prefix} displayed score changes from ${before.display} (${describeLevel(before.level)}) to ${after.display} (${describeLevel(after.level)}).`;
  }
  if (displayChanged) {
    return `${prefix} displayed score changes from ${before.display} to ${after.display}, but level stays ${describeLevel(after.level)}.`;
  }
  return `${prefix} displayed score stays ${after.display} (${describeLevel(after.level)}).`;
}

function evaluateSession(
  kind: CrossSessionKind,
  items: readonly LoadItem[],
  snapshot: CrossSessionSnapshot,
  current: ScoreSettings,
  proposed: ScoreSettings,
  defaults: ScoreSettings,
): CrossSessionEntry {
  const input = toScoreInput(items, snapshot);
  const before = scoreWithSettings(input, current);
  const after = scoreWithSettings(input, proposed);
  const restoredDefault = scoreWithSettings(input, defaults);
  const capacityBasis = resolveCapacityBasis(snapshot, before);
  const capacityLabel = capacityBasisLabel(capacityBasis);
  const displayChanged = before.display !== after.display;
  const levelChanged = before.level !== after.level;
  const onlyLevelChanged = levelChanged && !displayChanged;
  const defaultDisplayChanged = before.display !== restoredDefault.display;
  const defaultLevelChanged = before.level !== restoredDefault.level;

  return {
    kind,
    label: snapshot.label,
    capacityBasis,
    capacityLabel,
    before,
    after,
    restoredDefault,
    displayChanged,
    levelChanged,
    onlyLevelChanged,
    defaultDisplayChanged,
    defaultLevelChanged,
    explanation: explainSession(
      snapshot.label,
      capacityBasis,
      before,
      after,
      displayChanged,
      levelChanged,
      onlyLevelChanged,
    ),
  };
}

function explainDifference(
  editKind: SettingsEditKind,
  start: CrossSessionEntry,
  mid: CrossSessionEntry,
  changedLevels: CrossSessionKind[],
): string {
  const notes: string[] = [];

  if (
    start.capacityBasis === "unavailable" ||
    mid.capacityBasis === "unavailable"
  ) {
    notes.push(
      "An unavailable capacity keeps that session unknown regardless of the edit.",
    );
  }
  if (
    start.capacityBasis === "estimated" ||
    mid.capacityBasis === "estimated"
  ) {
    notes.push(
      "At least one session uses an estimated capacity, so its boundary check is approximate.",
    );
  }

  if (changedLevels.length === 1) {
    const only = changedLevels[0];
    if (editKind === "multiplier") {
      notes.push(
        `The multiplier change crosses a warning boundary only in ${only} because the two sessions have different context capacities.`,
      );
    } else if (editKind === "threshold") {
      notes.push(
        `The threshold edit changes the displayed level only in ${only} without altering either session's score number.`,
      );
    } else {
      notes.push(
        `The combined edit changes the displayed level only in ${only}.`,
      );
    }
  } else if (changedLevels.length === 2) {
    notes.push("Both sessions change displayed warning level under this edit.");
  } else if (start.displayChanged !== mid.displayChanged) {
    notes.push(
      "Only one session's displayed score changes, and neither crosses a warning boundary.",
    );
  } else if (editKind === "none") {
    notes.push("Current and proposed settings are identical.");
  } else {
    notes.push("Neither session changes displayed warning level.");
  }

  return notes.join(" ");
}

/**
 * Preview how one proposed multiplier or threshold edit affects start-of-session
 * and mid-session snapshots for the same items. Read-only: does not change
 * persisted preferences, current warnings, or running sessions.
 */
export function previewCrossSessionSettingsEdit(
  items: readonly LoadItem[],
  startOfSession: CrossSessionSnapshot,
  midSession: CrossSessionSnapshot,
  current: unknown,
  proposed: unknown,
): SettingsCrossSessionPreview {
  const currentCheck = checkScoreSettings(current);
  const proposedCheck = checkScoreSettings(proposed);
  const defaultCheck = checkScoreSettings(DEFAULT_SCORE_SETTINGS);

  const problems = [
    ...(!currentCheck.ok
      ? currentCheck.problems.map((problem) => `Current settings: ${problem}`)
      : []),
    ...(!proposedCheck.ok
      ? proposedCheck.problems.map((problem) => `Proposed settings: ${problem}`)
      : []),
    ...(!defaultCheck.ok
      ? defaultCheck.problems.map((problem) => `Default settings: ${problem}`)
      : []),
  ];

  if (!currentCheck.ok || !proposedCheck.ok || !defaultCheck.ok) {
    return {
      valid: false,
      readOnly: true,
      changedKeys: [],
      changedLevels: [],
      defaultChangedLevels: [],
      problems,
    };
  }

  const { changedKeys, editKind } = classifyEdit(
    currentCheck.settings,
    proposedCheck.settings,
  );
  const start = evaluateSession(
    "start-of-session",
    items,
    startOfSession,
    currentCheck.settings,
    proposedCheck.settings,
    defaultCheck.settings,
  );
  const mid = evaluateSession(
    "mid-session",
    items,
    midSession,
    currentCheck.settings,
    proposedCheck.settings,
    defaultCheck.settings,
  );

  const changedLevels: CrossSessionKind[] = [];
  if (start.levelChanged) changedLevels.push("start-of-session");
  if (mid.levelChanged) changedLevels.push("mid-session");

  const defaultChangedLevels: CrossSessionKind[] = [];
  if (start.defaultLevelChanged) defaultChangedLevels.push("start-of-session");
  if (mid.defaultLevelChanged) defaultChangedLevels.push("mid-session");

  const differsAcrossSessions =
    start.levelChanged !== mid.levelChanged ||
    start.displayChanged !== mid.displayChanged ||
    start.capacityBasis !== mid.capacityBasis;

  return {
    valid: true,
    readOnly: true,
    currentSettings: { ...currentCheck.settings },
    proposedSettings: { ...proposedCheck.settings },
    defaultSettings: { ...defaultCheck.settings },
    changedKeys,
    editKind,
    startOfSession: start,
    midSession: mid,
    changedLevels,
    defaultChangedLevels,
    differsAcrossSessions,
    whyDifferent: explainDifference(editKind, start, mid, changedLevels),
    problems: [],
  };
}

/**
 * Compare current settings against restored defaults on both session snapshots
 * using the existing settings validator. Read-only.
 */
export function compareCrossSessionWithRestoredDefaults(
  items: readonly LoadItem[],
  startOfSession: CrossSessionSnapshot,
  midSession: CrossSessionSnapshot,
  current: unknown,
): SettingsCrossSessionPreview {
  return previewCrossSessionSettingsEdit(
    items,
    startOfSession,
    midSession,
    current,
    DEFAULT_SCORE_SETTINGS,
  );
}

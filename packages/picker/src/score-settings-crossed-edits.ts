import {
  checkScoreSettings,
  DEFAULT_SCORE_SETTINGS,
  type ScoreSettings,
  type SettingsCheck,
} from "../../core/src/score-settings.ts";
import {
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import { readScoreSettings } from "./score-settings-view.ts";
import { scoreWarningText, type ScoreWarning } from "./score-warning.ts";

export type ScoreSettingKey = keyof ScoreSettings;

export type ScoreSettingsDraft = {
  readonly label: string;
  readonly kind: "edit" | "reset";
  readonly values?: ActionValues;
};

export type FieldProposal = {
  readonly raw: string | null;
  readonly numeric: number | null;
  readonly valid: boolean;
  readonly problem: string | null;
};

export type FieldStatus =
  | "unchanged"
  | "identical-change"
  | "left-only"
  | "right-only"
  | "disagreement";

export type ScoreSettingsFieldComparison = {
  readonly key: ScoreSettingKey;
  readonly label: string;
  readonly original: number;
  readonly originalText: string;
  readonly left: FieldProposal;
  readonly right: FieldProposal;
  readonly status: FieldStatus;
  readonly equivalentSpelling: boolean;
};

export type CrossedEditsInput = {
  readonly base: ScoreSettings;
  readonly left: ScoreSettingsDraft;
  readonly right: ScoreSettingsDraft;
  readonly currentWarning?: ScoreWarning;
};

export type CrossedEditsPreview = {
  readonly base: Readonly<ScoreSettings>;
  readonly leftLabel: string;
  readonly leftKind: "edit" | "reset";
  readonly rightLabel: string;
  readonly rightKind: "edit" | "reset";
  readonly fields: readonly ScoreSettingsFieldComparison[];
  readonly hasDisagreements: boolean;
  readonly leftCheck: SettingsCheck;
  readonly rightCheck: SettingsCheck;
  readonly combinedCheck: SettingsCheck | null;
  readonly problems: readonly string[];
  readonly currentWarning: Readonly<ScoreWarning> | null;
  readonly readOnly: true;
  readonly view: PickerView;
};

const FIELDS: readonly { key: ScoreSettingKey; label: string }[] = [
  { key: "warning", label: "Warning limit" },
  { key: "slowDown", label: "Slow down limit" },
  { key: "strongWarning", label: "Strong warning limit" },
  { key: "multiplier", label: "Multiplier" },
];

const PLAIN_DECIMAL = /^\d+(?:\.\d+)?$/;

function plainDecimal(value: number): string {
  const text = String(value);
  const exponentIndex = text.search(/[eE]/);
  if (exponentIndex === -1) return text;

  const mantissa = text.slice(0, exponentIndex);
  const exponent = Number(text.slice(exponentIndex + 1));
  const dotIndex = mantissa.indexOf(".");
  const decimalIndex = dotIndex === -1 ? mantissa.length : dotIndex;
  const digits = mantissa.replace(".", "");
  const nextDecimalIndex = decimalIndex + exponent;
  if (nextDecimalIndex <= 0) {
    return `0.${"0".repeat(-nextDecimalIndex)}${digits}`;
  }
  if (nextDecimalIndex >= digits.length) {
    return `${digits}${"0".repeat(nextDecimalIndex - digits.length)}`;
  }
  return `${digits.slice(0, nextDecimalIndex)}.${digits.slice(nextDecimalIndex)}`;
}

function settingsToValues(settings: ScoreSettings): ActionValues {
  return {
    warning: [plainDecimal(settings.warning)],
    slowDown: [plainDecimal(settings.slowDown)],
    strongWarning: [plainDecimal(settings.strongWarning)],
    multiplier: [plainDecimal(settings.multiplier)],
  };
}

function resolveDraftValues(draft: ScoreSettingsDraft): ActionValues {
  if (typeof draft.label !== "string" || draft.label.trim().length === 0) {
    throw new TypeError("Draft label must be a non-empty string.");
  }
  if (draft.kind === "reset") {
    return settingsToValues(DEFAULT_SCORE_SETTINGS);
  }
  if (draft.kind === "edit") {
    if (draft.values === undefined || draft.values === null) {
      throw new TypeError("Edit drafts must provide values.");
    }
    return draft.values;
  }
  throw new TypeError(`Unknown draft kind: ${String(draft.kind)}.`);
}

function parseFieldProposal(
  values: ActionValues,
  field: { key: ScoreSettingKey; label: string },
): FieldProposal {
  const entries = Object.hasOwn(values, field.key)
    ? values[field.key]
    : undefined;
  if (!Array.isArray(entries) || entries.length !== 1) {
    return {
      raw: null,
      numeric: null,
      valid: false,
      problem: `${field.label} must have exactly one value.`,
    };
  }
  const raw = entries[0];
  if (typeof raw !== "string" || !PLAIN_DECIMAL.test(raw)) {
    return {
      raw: typeof raw === "string" ? raw : null,
      numeric: null,
      valid: false,
      problem: `${field.label} must be a plain decimal number.`,
    };
  }
  return {
    raw,
    numeric: Number(raw),
    valid: true,
    problem: null,
  };
}

function proposalsMatch(left: FieldProposal, right: FieldProposal): boolean {
  if (left.valid && right.valid) {
    return left.numeric === right.numeric;
  }
  return left.raw !== null && left.raw === right.raw;
}

function classifyField(
  original: number,
  left: FieldProposal,
  right: FieldProposal,
): FieldStatus {
  const leftChanged = !(left.valid && left.numeric === original);
  const rightChanged = !(right.valid && right.numeric === original);

  if (!leftChanged && !rightChanged) return "unchanged";
  if (leftChanged && !rightChanged) return "left-only";
  if (!leftChanged && rightChanged) return "right-only";
  return proposalsMatch(left, right) ? "identical-change" : "disagreement";
}

function formatProposalText(proposal: FieldProposal): string {
  if (proposal.raw !== null) return proposal.raw;
  return "(missing)";
}

function statusLabel(
  status: FieldStatus,
  leftLabel: string,
  rightLabel: string,
): string {
  switch (status) {
    case "unchanged":
      return "Unchanged";
    case "identical-change":
      return "Same change in both drafts";
    case "left-only":
      return `Changed in ${leftLabel} only`;
    case "right-only":
      return `Changed in ${rightLabel} only`;
    case "disagreement":
      return "Disagreement";
  }
}

function snapshotWarning(warning: ScoreWarning): Readonly<ScoreWarning> {
  return Object.freeze({
    score: warning.score,
    level: warning.level,
    label: warning.label,
    symbol: warning.symbol,
    message: warning.message,
    note: warning.note,
    confirm: warning.confirm,
  });
}

function buildSummaryText(
  fields: readonly ScoreSettingsFieldComparison[],
  leftLabel: string,
  rightLabel: string,
  combinedCheck: SettingsCheck | null,
): string {
  const counts: Record<FieldStatus, number> = {
    unchanged: 0,
    "identical-change": 0,
    "left-only": 0,
    "right-only": 0,
    disagreement: 0,
  };
  for (const field of fields) {
    counts[field.status] += 1;
  }

  const parts: string[] = [];
  if (counts.disagreement > 0) {
    parts.push(
      `${counts.disagreement} disagreement${counts.disagreement === 1 ? "" : "s"}`,
    );
  }
  if (counts["identical-change"] > 0) {
    parts.push(
      `${counts["identical-change"]} identical change${counts["identical-change"] === 1 ? "" : "s"}`,
    );
  }
  if (counts["left-only"] > 0) {
    parts.push(
      `${counts["left-only"]} change${counts["left-only"] === 1 ? "" : "s"} in ${leftLabel} only`,
    );
  }
  if (counts["right-only"] > 0) {
    parts.push(
      `${counts["right-only"]} change${counts["right-only"] === 1 ? "" : "s"} in ${rightLabel} only`,
    );
  }
  if (counts.unchanged > 0) {
    parts.push(`${counts.unchanged} unchanged`);
  }

  const summary = parts.join(", ") + ".";
  if (combinedCheck === null) {
    return `${summary} Combined validation skipped because both drafts disagree on at least one field.`;
  }
  if (!combinedCheck.ok) {
    return `${summary} Combined values fail validation.`;
  }
  return `${summary} Combined values pass validation.`;
}

function buildFieldNotes(field: ScoreSettingsFieldComparison): string {
  const notes: string[] = [];
  if (field.equivalentSpelling) {
    notes.push("Equivalent decimal spelling.");
  }
  if (field.left.problem !== null) {
    notes.push(field.left.problem);
  }
  if (
    field.right.problem !== null &&
    field.right.problem !== field.left.problem
  ) {
    notes.push(field.right.problem);
  }
  return notes.join(" ");
}

export function previewCrossedScoreSettingsEdits(
  input: CrossedEditsInput,
): CrossedEditsPreview {
  const baseCheck = checkScoreSettings(input.base);
  if (!baseCheck.ok) {
    throw new TypeError(
      `Saved base score settings are invalid: ${baseCheck.problems.join(" ")}`,
    );
  }

  const leftValues = resolveDraftValues(input.left);
  const rightValues = resolveDraftValues(input.right);
  const leftCheck = readScoreSettings(leftValues);
  const rightCheck = readScoreSettings(rightValues);

  const fields: ScoreSettingsFieldComparison[] = FIELDS.map((field) => {
    const original = baseCheck.settings[field.key];
    const originalText = plainDecimal(original);
    const left = parseFieldProposal(leftValues, field);
    const right = parseFieldProposal(rightValues, field);
    const status = classifyField(original, left, right);
    const equivalentSpelling =
      left.valid &&
      right.valid &&
      left.numeric === right.numeric &&
      left.raw !== right.raw;

    return Object.freeze({
      key: field.key,
      label: field.label,
      original,
      originalText,
      left: Object.freeze(left),
      right: Object.freeze(right),
      status,
      equivalentSpelling,
    });
  });

  const hasDisagreements = fields.some(
    (field) => field.status === "disagreement",
  );

  let combinedCheck: SettingsCheck | null = null;
  if (!hasDisagreements) {
    const combinedValues: Record<string, string[]> = Object.create(null);
    for (const field of fields) {
      const chosen =
        field.status === "right-only"
          ? rightValues[field.key]
          : leftValues[field.key];
      if (Array.isArray(chosen)) {
        combinedValues[field.key] = [...chosen];
      }
    }
    combinedCheck = readScoreSettings(combinedValues);
  }

  const problems: string[] = [];
  if (combinedCheck !== null && !combinedCheck.ok) {
    problems.push(...combinedCheck.problems);
  } else if (hasDisagreements) {
    if (!leftCheck.ok) {
      for (const problem of leftCheck.problems) {
        problems.push(`${input.left.label}: ${problem}`);
      }
    }
    if (!rightCheck.ok) {
      for (const problem of rightCheck.problems) {
        problems.push(`${input.right.label}: ${problem}`);
      }
    }
  }

  const currentWarning =
    input.currentWarning === undefined
      ? null
      : snapshotWarning(input.currentWarning);

  const summaryText = buildSummaryText(
    fields,
    input.left.label,
    input.right.label,
    combinedCheck,
  );

  const body: ViewNode[] = [
    el(
      "p",
      {},
      `Read-only preview comparing ${input.left.label} and ${input.right.label} against the same saved values. Nothing is saved, no winner is selected, and the current warning is unchanged.`,
    ),
  ];

  if (currentWarning !== null) {
    body.push(
      el(
        "p",
        {},
        el(
          "strong",
          {},
          `Current warning (unchanged): ${scoreWarningText(currentWarning)}`,
        ),
      ),
    );
  }

  body.push(el("p", {}, summaryText));

  if (problems.length > 0) {
    body.push(
      el(
        "ul",
        { class: "error", role: "alert" },
        ...problems.map((problem) => el("li", {}, problem)),
      ),
    );
  }

  const leftHeading =
    input.left.kind === "reset"
      ? `${input.left.label} (restore defaults)`
      : input.left.label;
  const rightHeading =
    input.right.kind === "reset"
      ? `${input.right.label} (restore defaults)`
      : input.right.label;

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
          el("th", { scope: "col" }, "Field"),
          el("th", { scope: "col" }, "Original"),
          el("th", { scope: "col" }, leftHeading),
          el("th", { scope: "col" }, rightHeading),
          el("th", { scope: "col" }, "Status"),
          el("th", { scope: "col" }, "Notes"),
        ),
      ),
      el(
        "tbody",
        {},
        ...fields.map((field) =>
          el(
            "tr",
            {},
            el("th", { scope: "row" }, field.label),
            el("td", {}, field.originalText),
            el("td", {}, formatProposalText(field.left)),
            el("td", {}, formatProposalText(field.right)),
            el(
              "td",
              {},
              statusLabel(field.status, input.left.label, input.right.label),
            ),
            el("td", {}, buildFieldNotes(field)),
          ),
        ),
      ),
    ),
  );

  const announcement =
    problems.length > 0 ? `${summaryText} ${problems.join(" ")}` : summaryText;

  const view: PickerView = {
    title: "Reconcile score settings drafts",
    body,
    announcement,
  };

  return Object.freeze({
    base: Object.freeze({ ...baseCheck.settings }),
    leftLabel: input.left.label,
    leftKind: input.left.kind,
    rightLabel: input.right.label,
    rightKind: input.right.kind,
    fields: Object.freeze(fields),
    hasDisagreements,
    leftCheck,
    rightCheck,
    combinedCheck,
    problems: Object.freeze(problems),
    currentWarning,
    readOnly: true as const,
    view,
  });
}

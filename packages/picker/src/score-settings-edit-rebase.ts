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
import { plainDecimal, readScoreSettings } from "./score-settings-view.ts";

export type ScoreSettingKey = keyof ScoreSettings;

export type SubmittedFieldValue = {
  readonly raw: string | null;
  readonly numeric: number | null;
  readonly valid: boolean;
  readonly problem: string | null;
};

export type RebaseFieldStatus =
  "unchanged" | "submitted-only" | "latest-only" | "matching-edit" | "conflict";

export type ScoreSettingsRebaseField = {
  readonly key: ScoreSettingKey;
  readonly label: string;
  readonly defaultValue: number;
  readonly defaultText: string;
  readonly opened: number;
  readonly openedText: string;
  readonly submitted: SubmittedFieldValue;
  readonly latest: number;
  readonly latestText: string;
  readonly latestIsDefault: boolean;
  readonly status: RebaseFieldStatus;
  readonly equivalentSpelling: boolean;
  readonly proposed: number | null;
  readonly proposedText: string | null;
};

export type ScoreSettingsEditRebaseInput = {
  readonly opened: ScoreSettings;
  readonly submitted: ActionValues;
  readonly latest: ScoreSettings;
};

export type ScoreSettingsEditRebaseReview = {
  readonly opened: Readonly<ScoreSettings>;
  readonly latest: Readonly<ScoreSettings>;
  readonly defaults: Readonly<ScoreSettings>;
  readonly fields: readonly ScoreSettingsRebaseField[];
  readonly conflicts: readonly ScoreSettingsRebaseField[];
  readonly compatibleEdits: readonly ScoreSettingsRebaseField[];
  readonly unchangedFields: readonly ScoreSettingsRebaseField[];
  readonly hasConflicts: boolean;
  readonly latestMatchesDefaults: boolean;
  readonly otherEditorReset: boolean;
  readonly submittedCheck: SettingsCheck;
  readonly combinedProposal: Readonly<ScoreSettings> | null;
  readonly combinedCheck: SettingsCheck | null;
  readonly problems: readonly string[];
  readonly readOnly: true;
  readonly saved: false;
  readonly view: PickerView;
};

const FIELDS: readonly { key: ScoreSettingKey; label: string }[] =
  Object.freeze([
    { key: "warning", label: "Warning limit" },
    { key: "slowDown", label: "Slow down limit" },
    { key: "strongWarning", label: "Strong warning limit" },
    { key: "multiplier", label: "Multiplier" },
  ]);

const PLAIN_DECIMAL = /^\d+(?:\.\d+)?$/;

function parseSubmittedField(
  values: ActionValues,
  field: { key: ScoreSettingKey; label: string },
): SubmittedFieldValue {
  const entries = Object.hasOwn(values, field.key)
    ? values[field.key]
    : undefined;
  if (!Array.isArray(entries) || entries.length !== 1) {
    return Object.freeze({
      raw: null,
      numeric: null,
      valid: false,
      problem: `${field.label} must have exactly one value.`,
    });
  }
  const raw = entries[0];
  if (typeof raw !== "string" || !PLAIN_DECIMAL.test(raw)) {
    return Object.freeze({
      raw: typeof raw === "string" ? raw : null,
      numeric: null,
      valid: false,
      problem: `${field.label} must be a plain decimal number.`,
    });
  }
  return Object.freeze({
    raw,
    numeric: Number(raw),
    valid: true,
    problem: null,
  });
}

function validateSubmittedField(
  field: { key: ScoreSettingKey; label: string },
  submitted: SubmittedFieldValue,
): SubmittedFieldValue {
  if (!submitted.valid || submitted.numeric === null) return submitted;

  if (
    field.key !== "multiplier" &&
    submitted.raw !== null &&
    submitted.raw.includes(".") &&
    /[1-9]/.test(submitted.raw.slice(submitted.raw.indexOf(".") + 2))
  ) {
    return Object.freeze({
      ...submitted,
      valid: false,
      problem: `${field.label} must have at most one decimal place.`,
    });
  }

  const checked = checkScoreSettings({ [field.key]: submitted.numeric });
  const fieldProblem = checked.ok
    ? undefined
    : checked.problems.find(
        (problem) =>
          problem === `${field.label} must be a finite number above 0.` ||
          problem === `${field.label} must have at most one decimal place.`,
      );
  if (fieldProblem === undefined) return submitted;

  return Object.freeze({ ...submitted, valid: false, problem: fieldProblem });
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function classifyField(
  opened: number,
  submitted: SubmittedFieldValue,
  latest: number,
): RebaseFieldStatus {
  const submittedChanged = !(submitted.valid && submitted.numeric === opened);
  const latestChanged = latest !== opened;

  if (!submittedChanged && !latestChanged) return "unchanged";
  if (submittedChanged && !latestChanged) return "submitted-only";
  if (!submittedChanged && latestChanged) return "latest-only";
  if (submitted.valid && submitted.numeric === latest) return "matching-edit";
  return "conflict";
}

function statusText(status: RebaseFieldStatus): string {
  switch (status) {
    case "unchanged":
      return "Unchanged";
    case "submitted-only":
      return "Your edit only";
    case "latest-only":
      return "Latest edit only";
    case "matching-edit":
      return "Same edit on both sides";
    case "conflict":
      return "Conflict";
  }
}

function proposedValueForField(
  opened: number,
  submitted: SubmittedFieldValue,
  latest: number,
  status: RebaseFieldStatus,
): number | null {
  switch (status) {
    case "unchanged":
      return opened;
    case "submitted-only":
      return submitted.valid ? submitted.numeric : null;
    case "latest-only":
    case "matching-edit":
      return latest;
    case "conflict":
      return null;
  }
}

function formatSubmitted(submitted: SubmittedFieldValue): string {
  return submitted.raw !== null ? submitted.raw : "(missing)";
}

function buildNotes(field: ScoreSettingsRebaseField): string {
  const notes: string[] = [];
  if (field.equivalentSpelling) {
    notes.push("Equivalent decimal spelling.");
  }
  if (field.latestIsDefault && field.latest !== field.opened) {
    notes.push("Reset to default in latest stored values.");
  }
  if (field.submitted.problem !== null) {
    notes.push(field.submitted.problem);
  }
  return notes.join(" ");
}

function buildSummaryText(
  conflicts: readonly ScoreSettingsRebaseField[],
  compatibleEdits: readonly ScoreSettingsRebaseField[],
  unchangedFields: readonly ScoreSettingsRebaseField[],
  combinedCheck: SettingsCheck | null,
  hasInvalidSubmitted: boolean,
): string {
  const parts: string[] = [];
  if (conflicts.length > 0) {
    parts.push(
      `${conflicts.length} conflict${conflicts.length === 1 ? "" : "s"}`,
    );
  }
  if (compatibleEdits.length > 0) {
    parts.push(
      `${compatibleEdits.length} compatible edit${compatibleEdits.length === 1 ? "" : "s"}`,
    );
  }
  if (unchangedFields.length > 0) {
    parts.push(`${unchangedFields.length} unchanged`);
  }

  const counts = `${parts.join(", ")}.`;
  if (conflicts.length > 0) {
    return `${counts} Combined proposal skipped because both sides changed at least one field to different values.`;
  }
  if (hasInvalidSubmitted || combinedCheck === null) {
    return `${counts} Combined proposal skipped because at least one submitted field is invalid.`;
  }
  if (!combinedCheck.ok) {
    return `${counts} Combined proposal fails validation.`;
  }
  return `${counts} Combined proposal passes validation.`;
}

function buildFieldListSection(
  heading: string,
  fields: readonly ScoreSettingsRebaseField[],
): ViewNode {
  return el(
    "section",
    {},
    el("h2", {}, heading),
    el(
      "ul",
      {},
      ...fields.map((field) => {
        const detail =
          field.status === "conflict"
            ? `${field.label}: you submitted ${formatSubmitted(field.submitted)}, latest stored is ${field.latestText}, default is ${field.defaultText}.`
            : `${field.label}: ${statusText(field.status)} (${field.proposedText ?? "needs review"}, default ${field.defaultText}).`;
        return el("li", {}, detail);
      }),
    ),
  );
}

export function reviewScoreSettingsEditRebase(
  input: ScoreSettingsEditRebaseInput,
): ScoreSettingsEditRebaseReview {
  const openedCheck = checkScoreSettings(input.opened);
  if (!openedCheck.ok) {
    throw new TypeError(
      `Opened score settings are invalid: ${openedCheck.problems.join(" ")}`,
    );
  }

  const latestCheck = checkScoreSettings(input.latest);
  if (!latestCheck.ok) {
    throw new TypeError(
      `Latest stored score settings are invalid: ${latestCheck.problems.join(" ")}`,
    );
  }

  const submittedCheck = readScoreSettings(input.submitted);

  const fields: ScoreSettingsRebaseField[] = FIELDS.map((field) => {
    const defaultValue = DEFAULT_SCORE_SETTINGS[field.key];
    const defaultText = plainDecimal(defaultValue);
    const opened = openedCheck.settings[field.key];
    const openedText = plainDecimal(opened);
    const submitted = validateSubmittedField(
      field,
      parseSubmittedField(input.submitted, field),
    );
    const latest = latestCheck.settings[field.key];
    const latestText = plainDecimal(latest);
    const status = classifyField(opened, submitted, latest);
    const proposed = proposedValueForField(opened, submitted, latest, status);
    const proposedText = proposed !== null ? plainDecimal(proposed) : null;
    const matchesOpenedSpelling =
      submitted.valid &&
      submitted.numeric === opened &&
      submitted.raw !== openedText;
    const matchesLatestSpelling =
      submitted.valid &&
      submitted.numeric === latest &&
      submitted.raw !== latestText;
    const equivalentSpelling = matchesOpenedSpelling || matchesLatestSpelling;

    return Object.freeze({
      key: field.key,
      label: field.label,
      defaultValue,
      defaultText,
      opened,
      openedText,
      submitted,
      latest,
      latestText,
      latestIsDefault: latest === defaultValue,
      status,
      equivalentSpelling,
      proposed,
      proposedText,
    });
  });

  const conflicts = Object.freeze(
    fields.filter((field) => field.status === "conflict"),
  );
  const compatibleEdits = Object.freeze(
    fields.filter(
      (field) =>
        field.status === "submitted-only" ||
        field.status === "latest-only" ||
        field.status === "matching-edit",
    ),
  );
  const unchangedFields = Object.freeze(
    fields.filter((field) => field.status === "unchanged"),
  );

  const hasConflicts = conflicts.length > 0;
  const latestMatchesDefaults = fields.every((field) => field.latestIsDefault);
  const otherEditorReset =
    latestMatchesDefaults &&
    fields.some((field) => field.latest !== field.opened);
  const hasInvalidSubmitted = fields.some((field) => !field.submitted.valid);

  let combinedProposal: Readonly<ScoreSettings> | null = null;
  let combinedCheck: SettingsCheck | null = null;

  if (!hasConflicts && !hasInvalidSubmitted) {
    const proposalValues = {
      warning: fields[0].proposed as number,
      slowDown: fields[1].proposed as number,
      strongWarning: fields[2].proposed as number,
      multiplier: fields[3].proposed as number,
    };
    combinedProposal = Object.freeze(proposalValues);
    combinedCheck = checkScoreSettings(proposalValues);
  }

  const problems: string[] = fields.flatMap((field) =>
    field.submitted.problem === null ? [] : [field.submitted.problem],
  );
  if (combinedCheck !== null && !combinedCheck.ok) {
    for (const problem of combinedCheck.problems) {
      if (!problems.includes(problem)) problems.push(problem);
    }
  }

  const summaryText = buildSummaryText(
    conflicts,
    compatibleEdits,
    unchangedFields,
    combinedCheck,
    hasInvalidSubmitted,
  );

  const body: ViewNode[] = [
    el(
      "p",
      {},
      "Read-only comparison of the score settings shown when you opened the form, your submitted values, and the latest stored values. Nothing has been saved and neither edit has been discarded.",
    ),
  ];

  if (otherEditorReset) {
    body.push(
      el(
        "p",
        {},
        "The latest stored values match the default values, which indicates another editor reset the settings while this form was open.",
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

  if (conflicts.length > 0) {
    body.push(
      buildFieldListSection("Conflicts requiring your choice", conflicts),
    );
  }

  if (compatibleEdits.length > 0) {
    body.push(buildFieldListSection("Compatible edits", compatibleEdits));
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
          el("th", { scope: "col" }, "Field"),
          el("th", { scope: "col" }, "Default"),
          el("th", { scope: "col" }, "Opened"),
          el("th", { scope: "col" }, "Your submission"),
          el("th", { scope: "col" }, "Latest stored"),
          el("th", { scope: "col" }, "Status"),
          el("th", { scope: "col" }, "Proposed"),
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
            el("td", {}, field.defaultText),
            el("td", {}, field.openedText),
            el("td", {}, formatSubmitted(field.submitted)),
            el("td", {}, field.latestText),
            el("td", {}, statusText(field.status)),
            el("td", {}, field.proposedText ?? "Needs review"),
            el("td", {}, buildNotes(field)),
          ),
        ),
      ),
    ),
  );

  const announcement =
    problems.length > 0 ? `${summaryText} ${problems.join(" ")}` : summaryText;

  return Object.freeze({
    opened: Object.freeze({ ...openedCheck.settings }),
    latest: Object.freeze({ ...latestCheck.settings }),
    defaults: DEFAULT_SCORE_SETTINGS,
    fields: Object.freeze(fields),
    conflicts,
    compatibleEdits,
    unchangedFields,
    hasConflicts,
    latestMatchesDefaults,
    otherEditorReset,
    combinedProposal,
    problems: Object.freeze(problems),
    readOnly: true as const,
    saved: false as const,
    view: deepFreeze({
      title: "Review concurrent score settings edits",
      body,
      announcement,
    }),
    submittedCheck: deepFreeze(submittedCheck),
    combinedCheck: combinedCheck === null ? null : deepFreeze(combinedCheck),
  });
}

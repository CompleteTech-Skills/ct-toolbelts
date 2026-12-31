import {
  checkScoreSettings,
  type ScoreSettings,
  type SettingsCheck,
} from "../../core/src/score-settings.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

const FIELDS = [
  { key: "warning", label: "Warning limit" },
  { key: "slowDown", label: "Slow down limit" },
  { key: "strongWarning", label: "Strong warning limit" },
  { key: "multiplier", label: "Multiplier" },
] as const;

type FieldKey = (typeof FIELDS)[number]["key"];

const RULES_ID = "score-setting-rules";

const SINGLE_FIELD_MESSAGES = new Map<string, FieldKey>();
for (const field of FIELDS) {
  SINGLE_FIELD_MESSAGES.set(
    `${field.label} must have exactly one value.`,
    field.key,
  );
  SINGLE_FIELD_MESSAGES.set(
    `${field.label} must be a plain decimal number.`,
    field.key,
  );
  SINGLE_FIELD_MESSAGES.set(`${field.label} is missing.`, field.key);
  SINGLE_FIELD_MESSAGES.set(
    `${field.label} must be a finite number above 0.`,
    field.key,
  );
  SINGLE_FIELD_MESSAGES.set(
    `${field.label} must have at most one decimal place.`,
    field.key,
  );
}

const PAIR_FIELD_MESSAGES = new Map<string, readonly FieldKey[]>([
  [
    "Warning limit must be lower than slow down limit.",
    ["warning", "slowDown"],
  ],
  [
    "Slow down limit must be lower than strong warning limit.",
    ["slowDown", "strongWarning"],
  ],
]);

function fieldKeysForProblem(problem: string): readonly FieldKey[] {
  const single = SINGLE_FIELD_MESSAGES.get(problem);
  if (single !== undefined) return [single];
  return PAIR_FIELD_MESSAGES.get(problem) ?? [];
}

function groupProblemsByField(
  problems: readonly string[],
): Record<FieldKey, string[]> {
  const grouped: Record<FieldKey, string[]> = {
    warning: [],
    slowDown: [],
    strongWarning: [],
    multiplier: [],
  };
  for (const problem of problems) {
    for (const key of fieldKeysForProblem(problem)) {
      if (!grouped[key].includes(problem)) {
        grouped[key].push(problem);
      }
    }
  }
  return grouped;
}

const PLAIN_DECIMAL = /^\d+(?:\.\d+)?$/;

export function plainDecimal(value: number): string {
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

export function readScoreSettings(values: ActionValues): SettingsCheck {
  const problems: string[] = [];
  const parsed: Record<string, number> = {};

  for (const field of FIELDS) {
    const entries = Object.hasOwn(values, field.key)
      ? values[field.key]
      : undefined;
    if (!Array.isArray(entries) || entries.length !== 1) {
      problems.push(`${field.label} must have exactly one value.`);
      continue;
    }
    const raw = entries[0];
    if (typeof raw !== "string" || !PLAIN_DECIMAL.test(raw)) {
      problems.push(`${field.label} must be a plain decimal number.`);
      continue;
    }
    if (
      field.key !== "multiplier" &&
      raw.includes(".") &&
      /[1-9]/.test(raw.slice(raw.indexOf(".") + 2))
    ) {
      problems.push(`${field.label} must have at most one decimal place.`);
      continue;
    }
    parsed[field.key] = Number(raw);
  }

  if (problems.length > 0) {
    return { ok: false, problems };
  }

  return checkScoreSettings(parsed);
}

export function scoreSettingsView(
  settings: ScoreSettings,
  problems: readonly string[] = [],
  submittedValues?: ActionValues,
  submitActions?: readonly { value: string; label: string }[],
): PickerView {
  const body: ViewNode[] = [];

  if (problems.length > 0) {
    body.push(
      el(
        "ul",
        { id: "score-settings-errors", class: "error", role: "alert" },
        ...problems.map((problem) => el("li", {}, problem)),
      ),
    );
  }

  const groupedProblems = groupProblemsByField(problems);

  const fieldRows = FIELDS.map((field) => {
    const id = `score-setting-${field.key}`;
    const errorId = `${id}-error`;
    const fieldProblems = groupedProblems[field.key];
    const submitted =
      submittedValues !== undefined && Object.hasOwn(submittedValues, field.key)
        ? submittedValues[field.key]
        : undefined;
    const value =
      Array.isArray(submitted) &&
      submitted.length === 1 &&
      typeof submitted[0] === "string"
        ? submitted[0]
        : plainDecimal(settings[field.key]);
    const rowChildren: ViewNode[] = [
      el("label", { for: id }, field.label),
      " ",
      el("input", {
        id,
        ...(fieldProblems.length > 0
          ? { "aria-invalid": "true", "aria-describedby": errorId }
          : {}),
        name: field.key,
        type: "text",
        inputmode: "decimal",
        // Preference readers expect the value to end the input tag.
        value,
      }),
    ];
    if (fieldProblems.length > 0) {
      rowChildren.push(
        el("p", { id: errorId, class: "error" }, fieldProblems.join(" ")),
      );
    }
    return el("div", {}, ...rowChildren);
  });

  const fieldset = el(
    "fieldset",
    {
      "aria-describedby":
        problems.length > 0 ? `score-settings-errors ${RULES_ID}` : RULES_ID,
    },
    el("legend", {}, "Load score levels and multiplier"),
    el(
      "p",
      { id: RULES_ID },
      "Enter plain decimal numbers above 0. Limits must be in ascending order (warning limit < slow down limit < strong warning limit) and have at most one decimal place. Multiplier may have more than one decimal place.",
    ),
    ...fieldRows,
  );
  body.push(
    submitActions === undefined
      ? actionForm(
          "save-levels",
          {},
          fieldset,
          el("button", { type: "submit" }, "Save"),
        )
      : el(
          "form",
          {},
          fieldset,
          ...[{ value: "save-levels", label: "Save" }, ...submitActions].map(
            ({ value, label }) =>
              el("button", { type: "submit", name: "action", value }, label),
          ),
        ),
    actionForm(
      "reset-levels",
      {},
      el("button", { type: "submit" }, "Restore defaults"),
    ),
  );

  return {
    title: "Load score settings",
    body,
    announcement: problems.length > 0 ? problems.join(" ") : null,
  };
}

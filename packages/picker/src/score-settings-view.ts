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

  const fieldRows = FIELDS.map((field) => {
    const id = `score-setting-${field.key}`;
    const submitted = submittedValues?.[field.key];
    const value =
      Array.isArray(submitted) &&
      submitted.length === 1 &&
      typeof submitted[0] === "string"
        ? submitted[0]
        : plainDecimal(settings[field.key]);
    return el(
      "div",
      {},
      el("label", { for: id }, field.label),
      " ",
      el("input", {
        id,
        name: field.key,
        type: "text",
        inputmode: "decimal",
        value,
      }),
    );
  });

  const fieldset = el(
    "fieldset",
    problems.length > 0 ? { "aria-describedby": "score-settings-errors" } : {},
    el("legend", {}, "Load score levels and multiplier"),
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

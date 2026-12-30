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
): PickerView {
  const body: ViewNode[] = [];

  if (problems.length > 0) {
    body.push(
      el(
        "ul",
        { class: "error", role: "alert" },
        ...problems.map((problem) => el("li", {}, problem)),
      ),
    );
  }

  const fieldRows = FIELDS.map((field) => {
    const id = `score-setting-${field.key}`;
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
        value: String(settings[field.key]),
      }),
    );
  });

  body.push(
    actionForm(
      "save-levels",
      {},
      el(
        "fieldset",
        {},
        el("legend", {}, "Load score levels and multiplier"),
        ...fieldRows,
      ),
      el("button", { type: "submit" }, "Save"),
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

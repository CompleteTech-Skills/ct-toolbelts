import {
  DEFAULT_SCORE_SETTINGS,
  type ScoreSettings,
} from "../../../core/src/score-settings.ts";
import {
  plainDecimal,
  readScoreSettings,
} from "../../../picker/src/score-settings-view.ts";
import { createScreen, type ScreenEvent, type ScreenView } from "./screen.ts";

const FIELDS = [
  { key: "warning", label: "Warning limit" },
  { key: "slowDown", label: "Slow down limit" },
  { key: "strongWarning", label: "Strong warning limit" },
  { key: "multiplier", label: "Multiplier" },
] as const;
type FieldKey = (typeof FIELDS)[number]["key"];
export type PiScorePreferenceOutcome =
  { type: "submit"; settings: ScoreSettings } | { type: "close" };
export type PiScorePreferenceScreen = {
  render(width: number): string[];
  handleInput(data: string): void;
};

function valuesFrom(settings: ScoreSettings): Record<FieldKey, string> {
  return {
    warning: plainDecimal(settings.warning),
    slowDown: plainDecimal(settings.slowDown),
    strongWarning: plainDecimal(settings.strongWarning),
    multiplier: plainDecimal(settings.multiplier),
  };
}

function settingsFrom(values: Record<FieldKey, string>) {
  return readScoreSettings({
    warning: [values.warning],
    slowDown: [values.slowDown],
    strongWarning: [values.strongWarning],
    multiplier: [values.multiplier],
  });
}

export function createPiScorePreferenceScreen(
  initial: ScoreSettings,
  emit: (outcome: PiScorePreferenceOutcome) => void,
): PiScorePreferenceScreen {
  let values = valuesFrom(initial);
  let selected: FieldKey = "warning";
  let problems: string[] = [];

  function view(): ScreenView {
    return {
      title: "Load score settings",
      query: values[selected],
      notices: problems,
      rows: FIELDS.map((field) => ({
        id: field.key,
        text: `${field.label}: ${values[field.key]}`,
        detail: "Select to edit; enter a decimal in Query",
        selected: field.key === selected,
      })),
      actions: [
        {
          id: "defaults",
          label: "Restore defaults",
          enabled: true,
          confirm: false,
        },
        {
          id: "submit",
          label: "Submit proposed settings",
          enabled: true,
          confirm: false,
        },
      ],
    };
  }

  const screen = createScreen(view(), (event: ScreenEvent) => {
    if (event.type === "close") {
      emit({ type: "close" });
    } else if (event.type === "toggle") {
      if (FIELDS.some((field) => field.key === event.rowId)) {
        selected = event.rowId as FieldKey;
        screen.update(view());
      }
    } else if (event.type === "query") {
      values = { ...values, [selected]: event.text };
      const checked = settingsFrom(values);
      problems = checked.ok ? [] : checked.problems;
      screen.update(view());
    } else if (event.type === "action" && event.actionId === "defaults") {
      values = valuesFrom(DEFAULT_SCORE_SETTINGS);
      problems = [];
      screen.update(view());
    } else if (event.type === "action" && event.actionId === "submit") {
      const checked = settingsFrom(values);
      problems = checked.ok ? [] : checked.problems;
      if (checked.ok) emit({ type: "submit", settings: checked.settings });
      else screen.update(view());
    }
  });

  return {
    render: (width) => screen.render(width),
    handleInput: (data) => screen.handleInput(data),
  };
}

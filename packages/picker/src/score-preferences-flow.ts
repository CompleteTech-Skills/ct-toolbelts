import type { LoadScore, LoadScoreInput } from "../../core/src/load-score.ts";
import {
  openScoreSettings,
  scoreWithSettings,
  type ScoreSettings,
  type SettingsFile,
} from "../../core/src/score-settings.ts";
import type { ActionValues, PickerView } from "./picker-view.ts";
import { readScoreSettings, scoreSettingsView } from "./score-settings-view.ts";
import { describeScore, type ScoreWarning } from "./score-warning.ts";

export type ScorePreferencesInput = {
  file: SettingsFile;
  loadInput: Omit<LoadScoreInput, "multiplier">;
  estimate: boolean;
  personPresent: boolean;
};

export type ScorePreferencesState = {
  settings: ScoreSettings;
  score: LoadScore;
  warning: ScoreWarning;
  problems: string[];
  view: PickerView;
};

export type ScorePreferencesFlow = {
  open(): Promise<ScorePreferencesState>;
  handle(values: ActionValues): Promise<ScorePreferencesState>;
};

export function createScorePreferencesFlow(
  input: ScorePreferencesInput,
): ScorePreferencesFlow {
  const store = openScoreSettings(input.file);
  let current: ScoreSettings | undefined;

  const buildState = (
    settings: ScoreSettings,
    problems: readonly string[] = [],
  ): ScorePreferencesState => {
    const score = scoreWithSettings(input.loadInput, settings);
    const warning = describeScore(score, {
      estimate: input.estimate,
      personPresent: input.personPresent,
    });
    const problemList = [...problems];
    const view = scoreSettingsView(settings, problemList);
    return {
      settings: { ...settings },
      score,
      warning,
      problems: problemList,
      view,
    };
  };

  return {
    async open(): Promise<ScorePreferencesState> {
      const loaded = await store.read();
      current = { ...loaded.settings };
      const problems = loaded.problem === null ? [] : [loaded.problem];
      return buildState(current, problems);
    },

    async handle(values: ActionValues): Promise<ScorePreferencesState> {
      if (current === undefined) {
        const loaded = await store.read();
        current = { ...loaded.settings };
      }

      const actions = Object.hasOwn(values, "action")
        ? values.action
        : undefined;
      const action =
        Array.isArray(actions) && actions.length === 1 ? actions[0] : undefined;

      if (action === "save-levels") {
        const checked = readScoreSettings(values);
        if (!checked.ok) {
          return buildState(current, checked.problems);
        }

        let saved;
        try {
          saved = await store.save(checked.settings);
        } catch {
          return buildState(current, [
            "Could not save score settings. Previous values were kept.",
          ]);
        }
        if (!saved.ok) {
          return buildState(current, saved.problems);
        }

        current = { ...saved.settings };
        return buildState(current);
      }

      if (action === "reset-levels") {
        let defaults: ScoreSettings;
        try {
          defaults = await store.restoreDefaults();
        } catch {
          return buildState(current, [
            "Could not restore default score settings. Previous values were kept.",
          ]);
        }

        current = { ...defaults };
        return buildState(current);
      }

      return buildState(current, ["Unknown score settings action."]);
    },
  };
}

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
  usageBasis?: Parameters<typeof describeScore>[1]["usageBasis"];
  contextBasis?: Parameters<typeof describeScore>[1]["contextBasis"];
  usageEstimate?: Parameters<typeof describeScore>[1]["usageEstimate"];
  contextEstimate?: Parameters<typeof describeScore>[1]["contextEstimate"];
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

function captureValues(values: ActionValues): ActionValues {
  const captured: Record<string, string[]> = Object.create(null);
  for (const key of Object.keys(values)) {
    const entries = values[key];
    if (Array.isArray(entries)) {
      captured[key] = [...entries];
    }
  }
  return captured;
}

export function createScorePreferencesFlow(
  input: ScorePreferencesInput,
): ScorePreferencesFlow {
  const store = openScoreSettings(input.file);
  let current: ScoreSettings | undefined;
  let queue: Promise<void> = Promise.resolve();

  const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
    const result = queue.then(task);
    queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };

  const buildState = (
    settings: ScoreSettings,
    problems: readonly string[] = [],
    submittedValues?: ActionValues,
  ): ScorePreferencesState => {
    const score = scoreWithSettings(input.loadInput, settings);
    const warning = describeScore(score, {
      estimate: input.estimate,
      personPresent: input.personPresent,
      usageBasis: input.usageBasis,
      contextBasis: input.contextBasis,
      usageEstimate: input.usageEstimate,
      contextEstimate: input.contextEstimate,
    });
    const problemList = [...problems];
    const view = scoreSettingsView(settings, problemList, submittedValues);
    return {
      settings: { ...settings },
      score,
      warning,
      problems: problemList,
      view,
    };
  };

  return {
    open(): Promise<ScorePreferencesState> {
      return enqueue(async () => {
        const loaded = await store.read();
        current = { ...loaded.settings };
        const problems = loaded.problem === null ? [] : [loaded.problem];
        return buildState(current, problems);
      });
    },

    handle(values: ActionValues): Promise<ScorePreferencesState> {
      const captured = captureValues(values);
      return enqueue(async () => {
        if (current === undefined) {
          const loaded = await store.read();
          current = { ...loaded.settings };
        }

        const actions = Object.hasOwn(captured, "action")
          ? captured.action
          : undefined;
        const action =
          Array.isArray(actions) && actions.length === 1
            ? actions[0]
            : undefined;

        if (action === "save-levels") {
          const checked = readScoreSettings(captured);
          if (!checked.ok) {
            return buildState(current, checked.problems, captured);
          }

          let saved;
          try {
            saved = await store.save(checked.settings);
          } catch {
            return buildState(
              current,
              ["Could not save score settings. Previous values were kept."],
              captured,
            );
          }
          if (!saved.ok) {
            return buildState(current, saved.problems, captured);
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
      });
    },
  };
}

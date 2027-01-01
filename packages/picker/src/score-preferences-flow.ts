import type { LoadScore, LoadScoreInput } from "../../core/src/load-score.ts";
import {
  DEFAULT_SCORE_SETTINGS,
  openScoreSettings,
  scoreWithSettings,
  type ScoreSettings,
  type SettingsFile,
} from "../../core/src/score-settings.ts";
import type { ActionValues, PickerView } from "./picker-view.ts";
import { readScoreSettings, scoreSettingsView } from "./score-settings-view.ts";
import {
  describeScore,
  type DescribeScoreOptions,
  type ScoreWarning,
} from "./score-warning.ts";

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

type Observation = {
  loadInput: Omit<LoadScoreInput, "multiplier">;
  warningOptions: DescribeScoreOptions;
};

function captureLoadInput(
  loadInput: Omit<LoadScoreInput, "multiplier">,
): Omit<LoadScoreInput, "multiplier"> {
  // Read each field once, including getters and non-enumerable properties.
  return {
    items: loadInput.items.map((item) => ({
      kind: item.kind,
      tokens: item.tokens,
      loaded: item.loaded,
      definitionInContext: item.definitionInContext,
      inContext: item.inContext,
      resident: item.resident,
      residentTokens: item.residentTokens,
    })),
    totalContext: loadInput.totalContext,
    freeContext: loadInput.freeContext,
    residentTokens: loadInput.residentTokens,
    residentCount: loadInput.residentCount,
  };
}

function captureObservation(input: ScorePreferencesInput): Observation {
  return {
    loadInput: captureLoadInput(input.loadInput),
    warningOptions: {
      estimate: input.estimate,
      personPresent: input.personPresent,
      usageBasis: input.usageBasis,
      contextBasis: input.contextBasis,
      usageEstimate: input.usageEstimate,
      contextEstimate: input.contextEstimate,
    },
  };
}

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
    observation: Observation,
    problems: readonly string[] = [],
    submittedValues?: ActionValues,
  ): ScorePreferencesState => {
    const score = scoreWithSettings(observation.loadInput, settings);
    const warning = describeScore(score, observation.warningOptions);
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
      const observation = captureObservation(input);
      return enqueue(async () => {
        const loaded = await store.read();
        current = { ...loaded.settings };
        const problems = loaded.problem === null ? [] : [loaded.problem];
        return buildState(current, observation, problems);
      });
    },

    handle(values: ActionValues): Promise<ScorePreferencesState> {
      const captured = captureValues(values);
      const observation = captureObservation(input);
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
            return buildState(current, observation, checked.problems, captured);
          }

          const preview = buildState(checked.settings, observation);
          let saved;
          try {
            saved = await store.save(checked.settings);
          } catch {
            return buildState(
              current,
              observation,
              ["Could not save score settings. Previous values were kept."],
              captured,
            );
          }
          if (!saved.ok) {
            return buildState(current, observation, saved.problems, captured);
          }

          current = { ...saved.settings };
          return preview;
        }

        if (action === "reset-levels") {
          const preview = buildState(DEFAULT_SCORE_SETTINGS, observation);
          let defaults: ScoreSettings;
          try {
            defaults = await store.restoreDefaults();
          } catch {
            return buildState(current, observation, [
              "Could not restore default score settings. Previous values were kept.",
            ]);
          }

          current = { ...defaults };
          return preview;
        }

        return buildState(current, observation, [
          "Unknown score settings action.",
        ]);
      });
    },
  };
}

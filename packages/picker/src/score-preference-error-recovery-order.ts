import {
  DEFAULT_SCORE_SETTINGS,
  openScoreSettings,
  scoreWithSettings,
  type ScoreSettings,
} from "../../core/src/score-settings.ts";
import type { ActionValues, PickerView } from "./picker-view.ts";
import type {
  ScorePreferencesInput,
  ScorePreferencesState,
} from "./score-preferences-flow.ts";
import {
  plainDecimal,
  readScoreSettings,
  scoreSettingsView,
} from "./score-settings-view.ts";
import { describeScore } from "./score-warning.ts";

export const SCORE_SETTINGS_SAVE = "save-levels";
export const SCORE_SETTINGS_CANCEL = "discard-edits";
export const SCORE_SETTINGS_RESTORE_DEFAULTS = "reset-levels";

const KEYS = ["warning", "slowDown", "strongWarning", "multiplier"] as const;
type FieldKey = (typeof KEYS)[number];

export type ScoreSettingCorrection = {
  readonly problem: string;
  readonly fields: readonly FieldKey[];
};

export type ScorePreferenceErrorRecoveryState = ScorePreferencesState & {
  readonly draft: ActionValues;
  readonly dirty: boolean;
  readonly corrections: readonly ScoreSettingCorrection[];
};

export type ScorePreferenceErrorRecoveryFlow = {
  open(): Promise<ScorePreferenceErrorRecoveryState>;
  handle(values: ActionValues): Promise<ScorePreferenceErrorRecoveryState>;
};

const LABELS: Readonly<Record<FieldKey, string>> = {
  warning: "Warning limit",
  slowDown: "Slow down limit",
  strongWarning: "Strong warning limit",
  multiplier: "Multiplier",
};

function fieldsForProblem(problem: string): readonly FieldKey[] {
  if (problem === "Warning limit must be lower than slow down limit.") {
    return ["warning", "slowDown"];
  }
  if (problem === "Slow down limit must be lower than strong warning limit.") {
    return ["slowDown", "strongWarning"];
  }
  const malformed = KEYS.find((key) => problem.startsWith(`${LABELS[key]} `));
  if (malformed !== undefined) return [malformed];
  return [];
}

function acceptedThreshold(
  draft: ActionValues,
  key: "warning" | "slowDown" | "strongWarning",
): number | undefined {
  const values = draft[key];
  if (!Array.isArray(values) || values.length !== 1) return undefined;
  const value = values[0];
  if (typeof value !== "string" || !/^\d+(?:\.\d+)?$/.test(value))
    return undefined;
  if (value.includes(".") && /[1-9]/.test(value.slice(value.indexOf(".") + 2)))
    return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function currentProblems(draft: ActionValues): string[] {
  const checked = readScoreSettings(draft);
  const baseProblems = checked.ok ? [] : checked.problems;
  const singles = baseProblems.filter(
    (problem) => fieldsForProblem(problem).length === 1,
  );
  const warning = acceptedThreshold(draft, "warning");
  const slowDown = acceptedThreshold(draft, "slowDown");
  const strongWarning = acceptedThreshold(draft, "strongWarning");
  const pairs: string[] = [];
  if (
    warning !== undefined &&
    slowDown !== undefined &&
    !(warning < slowDown)
  ) {
    pairs.push("Warning limit must be lower than slow down limit.");
  }
  if (
    slowDown !== undefined &&
    strongWarning !== undefined &&
    !(slowDown < strongWarning)
  ) {
    pairs.push("Slow down limit must be lower than strong warning limit.");
  }
  const order = new Map<string, number>([
    ["Warning limit must be lower than slow down limit.", 1],
    ["Slow down limit must be lower than strong warning limit.", 3],
  ]);
  return [...singles, ...pairs].sort((left, right) => {
    const rank = (problem: string): number => {
      const pairRank = order.get(problem);
      if (pairRank !== undefined) return pairRank;
      const field = fieldsForProblem(problem)[0];
      return field === undefined
        ? Number.MAX_SAFE_INTEGER
        : KEYS.indexOf(field) * 2;
    };
    return rank(left) - rank(right);
  });
}

function settingsDraft(settings: ScoreSettings): ActionValues {
  return {
    warning: [plainDecimal(settings.warning)],
    slowDown: [plainDecimal(settings.slowDown)],
    strongWarning: [plainDecimal(settings.strongWarning)],
    multiplier: [plainDecimal(settings.multiplier)],
  };
}

function copyDraft(draft: ActionValues): ActionValues {
  const copy: Record<string, readonly string[]> = {};
  for (const key of KEYS) {
    const values = draft[key];
    if (Array.isArray(values)) copy[key] = [...values];
  }
  return copy;
}

function mergeDraft(
  previous: ActionValues,
  incoming: ActionValues,
): ActionValues {
  const merged: Record<string, readonly string[]> = {};
  for (const key of KEYS) {
    const source = Object.hasOwn(incoming, key) ? incoming[key] : previous[key];
    if (Array.isArray(source)) merged[key] = [...source];
  }
  return merged;
}

function dirty(draft: ActionValues, settings: ScoreSettings): boolean {
  return KEYS.some((key) => {
    const values = draft[key];
    return (
      !Array.isArray(values) ||
      values.length !== 1 ||
      values[0] !== plainDecimal(settings[key])
    );
  });
}

function action(values: ActionValues): string | undefined {
  const actions = values.action;
  return Array.isArray(actions) && actions.length === 1
    ? actions[0]
    : undefined;
}

export function createScorePreferenceErrorRecoveryOrder(
  input: ScorePreferencesInput,
): ScorePreferenceErrorRecoveryFlow {
  const store = openScoreSettings(input.file);
  let settings: ScoreSettings = { ...DEFAULT_SCORE_SETTINGS };
  let draft: ActionValues = settingsDraft(settings);
  let opened = false;
  let loadProblem: string | null = null;
  let queue: Promise<void> = Promise.resolve();

  const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
    const result = queue.then(task);
    queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };

  const build = (
    problems: readonly string[] = [],
  ): ScorePreferenceErrorRecoveryState => {
    const remaining = currentProblems(draft);
    const problemList = [...remaining];
    for (const problem of problems) {
      if (
        fieldsForProblem(problem).length === 0 &&
        !problemList.includes(problem)
      ) {
        problemList.push(problem);
      }
    }
    const corrections = remaining.map((problem) => ({
      problem,
      fields: fieldsForProblem(problem),
    }));
    const base: ScorePreferencesState = {
      settings: { ...settings },
      score: scoreWithSettings(input.loadInput, settings),
      warning: describeScore(scoreWithSettings(input.loadInput, settings), {
        estimate: input.estimate,
        personPresent: input.personPresent,
        usageBasis: input.usageBasis,
        contextBasis: input.contextBasis,
        usageEstimate: input.usageEstimate,
        contextEstimate: input.contextEstimate,
      }),
      problems: problemList,
      view: scoreSettingsView(settings, problemList, draft, [
        { value: SCORE_SETTINGS_CANCEL, label: "Discard changes" },
      ]),
    };
    return {
      ...base,
      draft: copyDraft(draft),
      dirty: dirty(draft, settings),
      corrections,
    };
  };

  const load = async (): Promise<void> => {
    const loaded = await store.read();
    settings = { ...loaded.settings };
    draft = settingsDraft(settings);
    loadProblem = loaded.problem;
    opened = true;
  };

  return {
    open() {
      return enqueue(async () => {
        await load();
        return build(loadProblem === null ? [] : [loadProblem]);
      });
    },
    handle(values) {
      const captured = copyDraft(values);
      const chosenAction = action(values);
      return enqueue(async () => {
        if (!opened) await load();
        if (chosenAction === SCORE_SETTINGS_CANCEL) {
          const loaded = await store.read();
          if (loaded.problem !== null) {
            return build([
              "Could not reload saved score settings. Your draft was kept.",
            ]);
          }
          settings = { ...loaded.settings };
          draft = settingsDraft(settings);
          loadProblem = loaded.problem;
          return build([]);
        }
        if (chosenAction === SCORE_SETTINGS_RESTORE_DEFAULTS) {
          draft = settingsDraft(DEFAULT_SCORE_SETTINGS as ScoreSettings);
          return build([]);
        }
        if (chosenAction === SCORE_SETTINGS_SAVE) {
          draft = mergeDraft(draft, captured);
          const checked = readScoreSettings(draft);
          if (!checked.ok) return build(checked.problems);
          try {
            const saved = await store.save(checked.settings);
            if (!saved.ok) return build(saved.problems);
            settings = { ...saved.settings };
            draft = settingsDraft(settings);
            return build([]);
          } catch {
            return build([
              "Could not save score settings. Previous values were kept.",
            ]);
          }
        }
        draft = mergeDraft(draft, captured);
        return build(currentProblems(draft));
      });
    },
  };
}

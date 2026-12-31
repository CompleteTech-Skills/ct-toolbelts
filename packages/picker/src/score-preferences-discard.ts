import {
  openScoreSettings,
  scoreWithSettings,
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

export const SAVE_LEVELS_ACTION = "save-levels";
export const DISCARD_EDITS_ACTION = "discard-edits";
export const RESET_LEVELS_ACTION = "reset-levels";

const SETTING_KEYS = [
  "warning",
  "slowDown",
  "strongWarning",
  "multiplier",
] as const;

export type ScorePreferencesDiscardState = ScorePreferencesState & {
  readonly draft: ActionValues;
  readonly dirty: boolean;
  readonly statusMessage: string | null;
};

export type ScorePreferencesDiscardFlow = {
  open(): Promise<ScorePreferencesDiscardState>;
  handle(values: ActionValues): Promise<ScorePreferencesDiscardState>;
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

function settingsToDraft(settings: ScoreSettings): ActionValues {
  return {
    warning: [plainDecimal(settings.warning)],
    slowDown: [plainDecimal(settings.slowDown)],
    strongWarning: [plainDecimal(settings.strongWarning)],
    multiplier: [plainDecimal(settings.multiplier)],
  };
}

function cloneDraft(values: ActionValues): ActionValues {
  const cloned: Record<string, string[]> = {};
  for (const key of SETTING_KEYS) {
    if (Object.hasOwn(values, key)) {
      const entries = values[key];
      if (Array.isArray(entries)) {
        cloned[key] = [...entries];
      }
    }
  }
  return cloned;
}

function hasFieldValues(values: ActionValues): boolean {
  return SETTING_KEYS.some((key) => Object.hasOwn(values, key));
}

function mergeDraft(
  currentDraft: ActionValues,
  incoming: ActionValues,
): ActionValues {
  const merged: Record<string, string[]> = {};
  for (const key of SETTING_KEYS) {
    const source = Object.hasOwn(incoming, key) ? incoming : currentDraft;
    if (Object.hasOwn(source, key)) {
      const entries = source[key];
      if (Array.isArray(entries)) {
        merged[key] = [...entries];
      }
    }
  }
  return merged;
}

function isDraftDirty(draft: ActionValues, saved: ScoreSettings): boolean {
  for (const key of SETTING_KEYS) {
    const entries = Object.hasOwn(draft, key) ? draft[key] : undefined;
    if (
      !Array.isArray(entries) ||
      entries.length !== 1 ||
      entries[0] !== plainDecimal(saved[key])
    ) {
      return true;
    }
  }
  return false;
}

function buildView(
  settings: ScoreSettings,
  draft: ActionValues,
  problems: readonly string[],
  statusMessage: string | null,
): PickerView {
  const baseView = scoreSettingsView(settings, problems, draft);
  const discardForm = actionForm(
    DISCARD_EDITS_ACTION,
    {},
    el("button", { type: "submit" }, "Discard changes"),
  );

  // Place Discard changes between Save and Restore defaults so discarding
  // unsaved edits stays clearly separate from restoring product defaults.
  const body: ViewNode[] = [...baseView.body];
  const insertAt = body.length > 0 ? body.length - 1 : 0;
  body.splice(insertAt, 0, discardForm);

  if (statusMessage !== null) {
    body.push(el("p", { role: "status" }, statusMessage));
  }

  const announcements: string[] = [];
  if (statusMessage !== null) {
    announcements.push(statusMessage);
  }
  if (baseView.announcement !== null) {
    announcements.push(baseView.announcement);
  }

  return {
    title: baseView.title,
    body,
    announcement: announcements.length > 0 ? announcements.join(" ") : null,
  };
}

export function createScorePreferencesDiscardFlow(
  input: ScorePreferencesInput,
): ScorePreferencesDiscardFlow {
  const store = openScoreSettings(input.file);
  let current: ScoreSettings | undefined;
  let draft: ActionValues | undefined;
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
    currentDraft: ActionValues,
    problems: readonly string[] = [],
    statusMessage: string | null = null,
  ): ScorePreferencesDiscardState => {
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
    const draftCopy = cloneDraft(currentDraft);
    const view = buildView(settings, draftCopy, problemList, statusMessage);

    return {
      settings: { ...settings },
      draft: draftCopy,
      dirty: isDraftDirty(draftCopy, settings),
      statusMessage,
      score,
      warning,
      problems: problemList,
      view,
    };
  };

  return {
    open(): Promise<ScorePreferencesDiscardState> {
      return enqueue(async () => {
        const loaded = await store.read();
        current = { ...loaded.settings };
        draft = settingsToDraft(current);
        const problems = loaded.problem === null ? [] : [loaded.problem];
        return buildState(current, draft, problems);
      });
    },

    handle(values: ActionValues): Promise<ScorePreferencesDiscardState> {
      const captured = captureValues(values);
      return enqueue(async () => {
        if (current === undefined || draft === undefined) {
          const loaded = await store.read();
          current = { ...loaded.settings };
          draft = settingsToDraft(current);
        }

        const actions = Object.hasOwn(captured, "action")
          ? captured.action
          : undefined;
        const action =
          Array.isArray(actions) && actions.length === 1
            ? actions[0]
            : undefined;

        if (action === SAVE_LEVELS_ACTION) {
          const checked = readScoreSettings(captured);
          if (!checked.ok) {
            draft = cloneDraft(captured);
            return buildState(current, draft, checked.problems);
          }

          let saved: SettingsCheck;
          try {
            saved = await store.save(checked.settings);
          } catch {
            draft = cloneDraft(captured);
            return buildState(current, draft, [
              "Could not save score settings. Previous values were kept.",
            ]);
          }
          if (!saved.ok) {
            draft = cloneDraft(captured);
            return buildState(current, draft, saved.problems);
          }

          current = { ...saved.settings };
          draft = settingsToDraft(current);
          return buildState(current, draft, [], "Score settings saved.");
        }

        if (action === DISCARD_EDITS_ACTION) {
          const preservedDraft = hasFieldValues(captured)
            ? mergeDraft(draft, captured)
            : draft;
          const loaded = await store.read();
          if (loaded.problem !== null) {
            draft = cloneDraft(preservedDraft);
            return buildState(current, draft, [
              "Could not reload saved score settings. Your draft was kept.",
            ]);
          }

          current = { ...loaded.settings };
          draft = settingsToDraft(current);
          return buildState(
            current,
            draft,
            [],
            "Discarded unsaved changes and reloaded saved score settings.",
          );
        }

        if (action === RESET_LEVELS_ACTION) {
          let defaults: ScoreSettings;
          try {
            defaults = await store.restoreDefaults();
          } catch {
            return buildState(current, draft, [
              "Could not restore default score settings. Previous values were kept.",
            ]);
          }

          current = { ...defaults };
          draft = settingsToDraft(current);
          return buildState(
            current,
            draft,
            [],
            "Restored default score settings.",
          );
        }

        return buildState(current, draft, ["Unknown score settings action."]);
      });
    },
  };
}

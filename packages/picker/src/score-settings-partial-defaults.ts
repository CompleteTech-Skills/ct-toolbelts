import {
  DEFAULT_SCORE_SETTINGS,
  openScoreSettings,
  type ScoreSettings,
  type SettingsCheck,
  type SettingsFile,
} from "../../core/src/score-settings.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import { readScoreSettings, scoreSettingsView } from "./score-settings-view.ts";

export type ScoreSettingKey = keyof ScoreSettings;
export type PartialResetScope = "levels" | "multiplier";

export const LEVEL_SETTING_KEYS: readonly ScoreSettingKey[] = Object.freeze([
  "warning",
  "slowDown",
  "strongWarning",
]);

export const MULTIPLIER_SETTING_KEYS: readonly ScoreSettingKey[] =
  Object.freeze(["multiplier"]);

const ALL_SETTING_KEYS: readonly ScoreSettingKey[] = Object.freeze([
  "warning",
  "slowDown",
  "strongWarning",
  "multiplier",
]);

const SETTING_LABELS: Readonly<Record<ScoreSettingKey, string>> = Object.freeze(
  {
    warning: "Warning limit",
    slowDown: "Slow down limit",
    strongWarning: "Strong warning limit",
    multiplier: "Multiplier",
  },
);

export type PartialDefaultsPreview = {
  readonly scope: PartialResetScope;
  readonly draft: ActionValues;
  readonly restoredFields: readonly ScoreSettingKey[];
  readonly untouchedFields: readonly ScoreSettingKey[];
  readonly check: SettingsCheck;
  readonly statusMessage: string;
  readonly view: PickerView;
};

export type PartialDefaultsState = {
  readonly saved: ScoreSettings;
  readonly draft: ActionValues;
  readonly restoredFields: readonly ScoreSettingKey[];
  readonly statusMessage: string | null;
  readonly problems: readonly string[];
  readonly dirty: boolean;
  readonly view: PickerView;
};

export type PartialDefaultsEditor = {
  open(): Promise<PartialDefaultsState>;
  handle(values: ActionValues): Promise<PartialDefaultsState>;
};

function plainDecimal(value: number): string {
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
  const draft: Record<string, string[]> = {};
  for (const key of ALL_SETTING_KEYS) {
    if (Object.hasOwn(values, key)) {
      const entries = values[key];
      if (Array.isArray(entries)) {
        draft[key] = [...entries];
      }
    }
  }
  return draft;
}

function mergeDraft(
  current: ActionValues,
  incoming: ActionValues,
): ActionValues {
  const merged: Record<string, string[]> = {};
  for (const key of ALL_SETTING_KEYS) {
    const source = Object.hasOwn(incoming, key) ? incoming : current;
    if (Object.hasOwn(source, key)) {
      const entries = source[key];
      if (Array.isArray(entries)) {
        merged[key] = [...entries];
      }
    }
  }
  return merged;
}

function isSameRawValue(
  entries: readonly string[] | undefined,
  expected: string,
): boolean {
  return (
    Array.isArray(entries) && entries.length === 1 && entries[0] === expected
  );
}

function isDraftDirty(draft: ActionValues, saved: ScoreSettings): boolean {
  for (const key of ALL_SETTING_KEYS) {
    const entries = Object.hasOwn(draft, key) ? draft[key] : undefined;
    if (!isSameRawValue(entries, plainDecimal(saved[key]))) {
      return true;
    }
  }
  return false;
}

function keysForScope(scope: PartialResetScope): readonly ScoreSettingKey[] {
  return scope === "levels" ? LEVEL_SETTING_KEYS : MULTIPLIER_SETTING_KEYS;
}

function buildStatusMessage(
  scope: PartialResetScope,
  restoredFields: readonly ScoreSettingKey[],
): string {
  if (restoredFields.length === 0) {
    const label = scope === "levels" ? "Warning levels are" : "Multiplier is";
    return `${label} already at default values. No fields changed.`;
  }
  const labels = restoredFields.map((key) => SETTING_LABELS[key]).join(", ");
  return `Returned to defaults: ${labels}. Changes are in the draft only; click Save to apply.`;
}

function buildView(
  saved: ScoreSettings,
  draft: ActionValues,
  problems: readonly string[],
  statusMessage: string | null,
): PickerView {
  const baseView = scoreSettingsView(saved, problems, draft);
  const extra: ViewNode[] = [];

  if (statusMessage !== null) {
    extra.push(el("p", { role: "status" }, statusMessage));
  }

  extra.push(
    actionForm(
      "restore-default-levels",
      {},
      el("button", { type: "submit" }, "Restore default levels"),
    ),
    actionForm(
      "restore-default-multiplier",
      {},
      el("button", { type: "submit" }, "Restore default multiplier"),
    ),
    actionForm("cancel-edit", {}, el("button", { type: "submit" }, "Cancel")),
  );

  const parts: string[] = [];
  if (statusMessage !== null) {
    parts.push(statusMessage);
  }
  if (baseView.announcement !== null) {
    parts.push(baseView.announcement);
  }

  return {
    title: baseView.title,
    body: [...baseView.body, ...extra],
    announcement: parts.length > 0 ? parts.join(" ") : null,
  };
}

export function previewPartialDefaultsReset(
  saved: ScoreSettings,
  currentDraft: ActionValues,
  scope: PartialResetScope,
): PartialDefaultsPreview {
  const targetKeys = keysForScope(scope);
  const targetSet = new Set<ScoreSettingKey>(targetKeys);
  const nextDraft: Record<string, string[]> = {};
  const restoredFields: ScoreSettingKey[] = [];
  const untouchedFields: ScoreSettingKey[] = [];

  for (const key of ALL_SETTING_KEYS) {
    const existing = Object.hasOwn(currentDraft, key)
      ? currentDraft[key]
      : undefined;

    if (targetSet.has(key)) {
      const defaultText = plainDecimal(DEFAULT_SCORE_SETTINGS[key]);
      if (!isSameRawValue(existing, defaultText)) {
        restoredFields.push(key);
      }
      nextDraft[key] = [defaultText];
    } else {
      untouchedFields.push(key);
      if (Array.isArray(existing)) {
        nextDraft[key] = [...existing];
      }
    }
  }

  const frozenRestored = Object.freeze(restoredFields);
  const frozenUntouched = Object.freeze(untouchedFields);
  const check = readScoreSettings(nextDraft);
  const problems = check.ok ? [] : check.problems;
  const statusMessage = buildStatusMessage(scope, frozenRestored);
  const view = buildView(saved, nextDraft, problems, statusMessage);

  return Object.freeze({
    scope,
    draft: nextDraft,
    restoredFields: frozenRestored,
    untouchedFields: frozenUntouched,
    check,
    statusMessage,
    view,
  });
}

export function createPartialDefaultsEditor(
  file: SettingsFile,
): PartialDefaultsEditor {
  const store = openScoreSettings(file);
  let saved: ScoreSettings | undefined;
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

  const ensureLoaded = async (): Promise<{
    saved: ScoreSettings;
    draft: ActionValues;
    problem: string | null;
  }> => {
    if (saved === undefined || draft === undefined) {
      const loaded = await store.read();
      saved = { ...loaded.settings };
      draft = settingsToDraft(saved);
      return { saved, draft, problem: loaded.problem };
    }
    return { saved, draft, problem: null };
  };

  const buildState = (
    currentSaved: ScoreSettings,
    currentDraft: ActionValues,
    restoredFields: readonly ScoreSettingKey[] = [],
    statusMessage: string | null = null,
    problems: readonly string[] = [],
  ): PartialDefaultsState => {
    const frozenRestored = Object.freeze([...restoredFields]);
    const problemList = Object.freeze([...problems]);
    return {
      saved: { ...currentSaved },
      draft: cloneDraft(currentDraft),
      restoredFields: frozenRestored,
      statusMessage,
      problems: problemList,
      dirty: isDraftDirty(currentDraft, currentSaved),
      view: buildView(currentSaved, currentDraft, problemList, statusMessage),
    };
  };

  return {
    open(): Promise<PartialDefaultsState> {
      return enqueue(async () => {
        const loaded = await store.read();
        saved = { ...loaded.settings };
        draft = settingsToDraft(saved);
        const problems = loaded.problem === null ? [] : [loaded.problem];
        return buildState(saved, draft, [], null, problems);
      });
    },

    handle(values: ActionValues): Promise<PartialDefaultsState> {
      const captured = captureValues(values);
      return enqueue(async () => {
        const loaded = await ensureLoaded();
        const currentSaved = loaded.saved;
        const currentDraft = loaded.draft;

        const actions = Object.hasOwn(captured, "action")
          ? captured.action
          : undefined;
        const action =
          Array.isArray(actions) && actions.length === 1
            ? actions[0]
            : undefined;

        if (
          action === "restore-default-levels" ||
          action === "restore-default-multiplier"
        ) {
          const scope: PartialResetScope =
            action === "restore-default-levels" ? "levels" : "multiplier";
          const merged = mergeDraft(currentDraft, captured);
          const preview = previewPartialDefaultsReset(
            currentSaved,
            merged,
            scope,
          );
          draft = cloneDraft(preview.draft);
          const problems = preview.check.ok ? [] : preview.check.problems;
          return buildState(
            currentSaved,
            draft,
            preview.restoredFields,
            preview.statusMessage,
            problems,
          );
        }

        if (action === "save-levels") {
          const submitted = mergeDraft(currentDraft, captured);
          const checked = readScoreSettings(submitted);
          if (!checked.ok) {
            draft = cloneDraft(submitted);
            return buildState(currentSaved, draft, [], null, checked.problems);
          }

          let stored: SettingsCheck;
          try {
            stored = await store.save(checked.settings);
          } catch {
            draft = cloneDraft(submitted);
            return buildState(currentSaved, draft, [], null, [
              "Could not save score settings. Previous values were kept.",
            ]);
          }
          if (!stored.ok) {
            draft = cloneDraft(submitted);
            return buildState(currentSaved, draft, [], null, stored.problems);
          }

          saved = { ...stored.settings };
          draft = settingsToDraft(saved);
          return buildState(saved, draft, [], "Score settings saved.");
        }

        if (action === "reset-levels") {
          let defaults: ScoreSettings;
          try {
            defaults = await store.restoreDefaults();
          } catch {
            return buildState(currentSaved, currentDraft, [], null, [
              "Could not restore default score settings. Previous values were kept.",
            ]);
          }

          saved = { ...defaults };
          draft = settingsToDraft(saved);
          return buildState(
            saved,
            draft,
            ALL_SETTING_KEYS,
            "Restored all score settings to defaults.",
          );
        }

        if (action === "cancel-edit") {
          draft = settingsToDraft(currentSaved);
          return buildState(
            currentSaved,
            draft,
            [],
            "Draft changes cancelled. Saved values kept.",
          );
        }

        return buildState(currentSaved, currentDraft, [], null, [
          "Unknown score settings action.",
        ]);
      });
    },
  };
}

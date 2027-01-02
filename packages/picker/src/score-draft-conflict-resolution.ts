import {
  DEFAULT_SCORE_SETTINGS,
  openScoreSettings,
  scoreWithSettings,
  checkScoreSettings,
  type ScoreSettings,
  type SettingsCheck,
} from "../../core/src/score-settings.ts";
import type { LoadScoreInput } from "../../core/src/load-score.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
} from "./picker-view.ts";
import {
  reviewScoreSettingsEditRebase,
  type ScoreSettingsEditRebaseReview,
  type ScoreSettingKey,
} from "./score-settings-edit-rebase.ts";
import { describeScore, type ScoreWarning } from "./score-warning.ts";
import type { SettingsFile } from "../../core/src/score-settings.ts";

export type ScoreDraftConflictResolutionInput = {
  file: SettingsFile;
  loadInput: Omit<LoadScoreInput, "multiplier">;
  estimate: boolean;
  personPresent: boolean;
};

export type ScoreDraftConflictResolutionState = {
  review: ScoreSettingsEditRebaseReview | null;
  settings: Readonly<ScoreSettings>;
  choices: Readonly<Partial<Record<ScoreSettingKey, "saved" | "draft">>>;
  check: SettingsCheck | null;
  warning: ScoreWarning;
  problems: readonly string[];
  cancelled: boolean;
  saved: boolean;
  view: PickerView;
};

export type ScoreDraftConflictResolution = {
  begin(
    opened: ScoreSettings,
    submitted: ActionValues,
  ): Promise<ScoreDraftConflictResolutionState>;
  choose(
    choices: Partial<Record<ScoreSettingKey, "saved" | "draft">>,
  ): Promise<ScoreDraftConflictResolutionState>;
  save(): Promise<ScoreDraftConflictResolutionState>;
  cancel(): ScoreDraftConflictResolutionState;
  restoreDefaults(): Promise<ScoreDraftConflictResolutionState>;
};

const KEYS: readonly ScoreSettingKey[] = [
  "warning",
  "slowDown",
  "strongWarning",
  "multiplier",
];

function sameSettings(a: ScoreSettings, b: ScoreSettings): boolean {
  return KEYS.every((key) => a[key] === b[key]);
}

function warningFor(
  input: ScoreDraftConflictResolutionInput,
  settings: ScoreSettings,
): ScoreWarning {
  return describeScore(scoreWithSettings(input.loadInput, settings), {
    estimate: input.estimate,
    personPresent: input.personPresent,
  });
}

export function createScoreDraftConflictResolution(
  input: ScoreDraftConflictResolutionInput,
): ScoreDraftConflictResolution {
  const store = openScoreSettings(input.file);
  let opened: ScoreSettings | undefined;
  let submitted: ActionValues | undefined;
  let review: ScoreSettingsEditRebaseReview | null = null;
  let choices: Partial<Record<ScoreSettingKey, "saved" | "draft">> = {};
  let current = { ...DEFAULT_SCORE_SETTINGS };

  const proposal = (): {
    settings: ScoreSettings | null;
    check: SettingsCheck | null;
    problems: string[];
  } => {
    if (review === null) return { settings: null, check: null, problems: [] };
    const settings: ScoreSettings = {
      warning: review.fields[0].proposed ?? review.fields[0].latest,
      slowDown: review.fields[1].proposed ?? review.fields[1].latest,
      strongWarning: review.fields[2].proposed ?? review.fields[2].latest,
      multiplier: review.fields[3].proposed ?? review.fields[3].latest,
    };
    for (const field of review.conflicts) {
      const choice = choices[field.key];
      if (choice === "saved") settings[field.key] = field.latest;
      if (choice === "draft" && field.submitted.numeric !== null) {
        settings[field.key] = field.submitted.numeric;
      }
    }
    const check =
      review.conflicts.some((field) => choices[field.key] === undefined) ||
      review.fields.some((field) => !field.submitted.valid)
        ? null
        : awaitlessCheck(settings);
    return {
      settings,
      check,
      problems: check !== null && !check.ok ? check.problems : [],
    };
  };

  const buildState = (
    problems: readonly string[] = [],
    cancelled = false,
    saved = false,
  ): ScoreDraftConflictResolutionState => {
    const resolved = proposal();
    const visible = resolved.settings ?? current;
    const warning =
      resolved.check?.ok === false
        ? warningFor(input, current)
        : warningFor(input, visible);
    const body = [
      el(
        "p",
        {},
        "Choose saved or drafted values for each conflict. Review the complete settings and example warning before saving.",
      ),
    ];
    if (review !== null) {
      for (const field of review.conflicts) {
        body.push(
          el(
            "fieldset",
            {},
            el(
              "legend",
              {},
              `${field.label}: saved ${field.latestText}; drafted ${field.submitted.raw ?? "(missing)"}`,
            ),
            el(
              "label",
              {},
              `${field.label} choice`,
              el(
                "select",
                { name: `choice-${field.key}` },
                el(
                  "option",
                  {
                    value: "",
                    ...(choices[field.key] === undefined
                      ? { selected: true }
                      : {}),
                  },
                  "Choose a value",
                ),
                el(
                  "option",
                  {
                    value: "saved",
                    ...(choices[field.key] === "saved"
                      ? { selected: true }
                      : {}),
                  },
                  `Use saved (${field.latestText})`,
                ),
                el(
                  "option",
                  {
                    value: "draft",
                    ...(choices[field.key] === "draft"
                      ? { selected: true }
                      : {}),
                  },
                  `Use drafted (${field.submitted.raw ?? "invalid"})`,
                ),
              ),
            ),
          ),
        );
      }
    }
    body.push(
      el(
        "p",
        {},
        resolved.check?.ok === false
          ? `The proposed settings are invalid. Current saved example warning: ${warning.score} (${warning.label}).`
          : `Example warning: ${warning.score} (${warning.label}).`,
      ),
    );
    if (problems.length > 0)
      body.push(
        el(
          "ul",
          { role: "alert", class: "error" },
          ...problems.map((problem) => el("li", {}, problem)),
        ),
      );
    if (review !== null) {
      body.push(
        actionForm(
          "choose",
          {},
          el("button", { type: "submit" }, "Review choices"),
        ),
      );
      body.push(
        actionForm(
          "save",
          {},
          el(
            "button",
            {
              type: "submit",
              ...(resolved.check?.ok ? {} : { disabled: true }),
            },
            "Save score settings",
          ),
        ),
      );
      body.push(
        actionForm("cancel", {}, el("button", { type: "submit" }, "Cancel")),
      );
    }
    body.push(
      actionForm(
        "restore-defaults",
        {},
        el("button", { type: "submit" }, "Restore defaults"),
      ),
    );
    return {
      review,
      settings: Object.freeze({ ...visible }),
      choices: Object.freeze({ ...choices }),
      check: resolved.check,
      warning,
      problems: Object.freeze([...problems]),
      cancelled,
      saved,
      view: {
        title: "Resolve score settings draft conflicts",
        body,
        announcement:
          problems.join(" ") || `Example warning: ${warning.label}.`,
      },
    };
  };

  return {
    async begin(base, draft) {
      const loaded = await store.read();
      opened = { ...base };
      submitted = draft;
      current = { ...loaded.settings };
      review = reviewScoreSettingsEditRebase({
        opened,
        submitted,
        latest: current,
      });
      choices = {};
      return buildState(loaded.problem === null ? [] : [loaded.problem]);
    },
    async choose(nextChoices) {
      choices = { ...choices, ...nextChoices };
      return buildState(proposal().problems);
    },
    async save() {
      if (review === null || opened === undefined || submitted === undefined)
        return buildState(["There is no draft under review."]);
      const loaded = await store.read();
      if (loaded.problem !== null)
        return buildState([
          "Could not verify latest score settings. Your draft was kept.",
        ]);
      if (!sameSettings(loaded.settings, review.latest)) {
        current = { ...loaded.settings };
        review = reviewScoreSettingsEditRebase({
          opened,
          submitted,
          latest: current,
        });
        choices = {};
        return buildState([
          "Score settings changed during review. Resolve the updated conflicts before saving.",
        ]);
      }
      const resolved = proposal();
      if (
        resolved.settings === null ||
        resolved.check === null ||
        !resolved.check.ok
      ) {
        return buildState(
          resolved.problems.length > 0
            ? resolved.problems
            : [
                "Choose a value for every conflict and provide valid settings before saving.",
              ],
        );
      }
      const saved = await store.save(resolved.settings);
      if (!saved.ok) return buildState(saved.problems);
      current = { ...saved.settings };
      return buildState([], false, true);
    },
    cancel() {
      choices = {};
      return buildState([], true, false);
    },
    async restoreDefaults() {
      try {
        current = await store.restoreDefaults();
        review = null;
        choices = {};
        return buildState([], false, true);
      } catch {
        return buildState([
          "Could not restore default score settings. Previous values were kept.",
        ]);
      }
    },
  };
}

function awaitlessCheck(settings: ScoreSettings): SettingsCheck {
  return checkScoreSettings(settings);
}

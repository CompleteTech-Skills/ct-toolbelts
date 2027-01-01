import type {
  ScoreSettings,
  SettingsCheck,
} from "../../core/src/score-settings.ts";
import { el, type ViewElement } from "./picker-view.ts";
import {
  previewCrossedScoreSettingsEdits,
  type CrossedEditsInput,
} from "./score-settings-crossed-edits.ts";
import {
  previewScoreSettingsSequence,
  type FirstPoint,
  type LevelComparisonRow,
  type LoadScoreSequencePreviewInput,
  type WarningLevelKey,
} from "./score-settings-sequence-preview.ts";

type LevelPoint = FirstPoint & {
  readonly key: WarningLevelKey;
  readonly label: string;
};

type SequenceRow = {
  readonly source: "base" | "left" | "right" | "combined";
  readonly label: string;
  readonly settings: Readonly<ScoreSettings>;
  readonly points: readonly LevelPoint[];
};

export type ScoreSettingsJointSequencePreview = {
  readonly readOnly: true;
  readonly rows: readonly SequenceRow[];
  readonly problems: readonly string[];
};

export function previewScoreSettingsJointSequence(
  input: CrossedEditsInput,
  sequence: LoadScoreSequencePreviewInput,
): ScoreSettingsJointSequencePreview {
  const comparison = previewCrossedScoreSettingsEdits(input);
  const { base, leftCheck, rightCheck, combinedCheck } = comparison;
  const problems: string[] = [];
  const rows: SequenceRow[] = [];
  let savedLevels: readonly LevelComparisonRow[] | undefined;

  function score(settings: ScoreSettings) {
    const preview = previewScoreSettingsSequence(base, settings, sequence);
    if (!preview.valid) throw new TypeError(preview.problems.join(" "));
    return preview.levels;
  }

  function addDraft(
    source: "left" | "right" | "combined",
    label: string,
    check: SettingsCheck,
  ) {
    if (!check.ok) {
      problems.push(
        `${label} preview unavailable. ${check.problems.join(" ")}`,
      );
      return;
    }
    const levels = score(check.settings);
    savedLevels ??= levels;
    rows.push({
      source,
      label,
      settings: check.settings,
      points: levels.map(({ key, label, draft }) => ({ key, label, ...draft })),
    });
  }

  const reset = " (restore defaults)";
  addDraft(
    "left",
    `Draft 1 — ${comparison.leftLabel}${comparison.leftKind === "reset" ? reset : ""}`,
    leftCheck,
  );
  addDraft(
    "right",
    `Draft 2 — ${comparison.rightLabel}${comparison.rightKind === "reset" ? reset : ""}`,
    rightCheck,
  );

  if (!leftCheck.ok || !rightCheck.ok) {
    problems.push(
      "Combined preview unavailable. Both drafts must be valid on their own.",
    );
  } else if (combinedCheck === null) {
    const fields = comparison.fields
      .filter((field) => field.status === "disagreement")
      .map((field) => field.label);
    problems.push(
      `Combined preview unavailable. The drafts disagree on ${fields.join(", ")}.`,
    );
  } else {
    addDraft("combined", "Combined", combinedCheck);
  }

  // Reuse the saved side of a comparison unless both drafts were invalid.
  const levels = savedLevels ?? score(base);
  rows.unshift({
    source: "base",
    label: "Saved settings",
    settings: base,
    points: levels.map(({ key, label, saved }) => ({ key, label, ...saved })),
  });
  return { readOnly: true, rows, problems };
}

function pointText(point: FirstPoint): string {
  const score = point.score ? ` (score ${point.score.display})` : "";
  switch (point.status) {
    case "unknown":
      return "Unknown (capacity unavailable)";
    case "never-reached":
      return "Never reached";
    case "already-reached":
      return `Already reached at the start${score}`;
    case "reached":
      return `Group ${point.step}${score}`;
  }
}

export function scoreSettingsJointSequenceSection(
  input: CrossedEditsInput,
  sequence: LoadScoreSequencePreviewInput,
): ViewElement {
  const { rows, problems } = previewScoreSettingsJointSequence(input, sequence);
  return el(
    "section",
    { "aria-label": "First warning points across score settings drafts" },
    el("h2", {}, "When each warning level is first reached"),
    el(
      "p",
      {},
      "This read-only preview uses the same proposed load groups for each row. Nothing is saved or applied.",
    ),
    ...problems.map((problem) => el("p", { class: "error" }, problem)),
    el(
      "table",
      {},
      el(
        "thead",
        {},
        el(
          "tr",
          {},
          el("th", { scope: "col" }, "Settings"),
          el("th", { scope: "col" }, "Multiplier"),
          ...rows[0].points.map(({ label }) =>
            el("th", { scope: "col" }, label),
          ),
        ),
      ),
      el(
        "tbody",
        {},
        ...rows.map(({ label, settings, points }) =>
          el(
            "tr",
            {},
            el("th", { scope: "row" }, label),
            el("td", {}, String(settings.multiplier)),
            ...points.map((point) =>
              el(
                "td",
                {},
                pointText(point),
                el("br", {}),
                el("small", {}, `Limit ${settings[point.key]}`),
              ),
            ),
          ),
        ),
      ),
    ),
  );
}

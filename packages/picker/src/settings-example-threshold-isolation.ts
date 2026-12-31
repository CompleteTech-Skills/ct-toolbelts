import { el, type ViewNode } from "./picker-view.ts";
import { scoreSettingsExampleCalibration } from "./score-settings-example-calibration.ts";
import { describeScore, type ScoreWarning } from "./score-warning.ts";

const explanations = {
  unchanged: "The displayed score and level stay the same.",
  "score-only": "The score changes but the level stays the same.",
  cancelled: "The changes cancel out at the saved level.",
  "combined-only": "The edits change the level only together.",
  multiplier: "The multiplier alone reaches the draft level.",
  boundaries: "The boundaries alone reach the draft level.",
  either: "Either edit alone reaches the draft level.",
  mixed:
    "An edit alone changes the level, and together the edits reach a different level.",
};

type Outcomes = {
  saved: ScoreWarning;
  multiplierOnly: ScoreWarning;
  boundariesOnly: ScoreWarning;
  combined: ScoreWarning;
};

type Effect = keyof typeof explanations;

export type SettingsExampleThresholdIsolation =
  | {
      valid: true;
      rows: (Outcomes & { example: string; effect: Effect })[];
      problems: [];
    }
  | { valid: false; rows: []; problems: string[] };

function levelEffect({
  saved,
  multiplierOnly,
  boundariesOnly,
  combined,
}: Outcomes): Effect {
  const multiplierMoved = multiplierOnly.level !== saved.level;
  const boundariesMoved = boundariesOnly.level !== saved.level;
  if (combined.level === saved.level) {
    if (multiplierMoved || boundariesMoved) return "cancelled";
    return saved.score === combined.score ? "unchanged" : "score-only";
  }
  if (!multiplierMoved && !boundariesMoved) return "combined-only";
  if (multiplierOnly.level === combined.level) {
    return boundariesOnly.level === combined.level ? "either" : "multiplier";
  }
  return boundariesOnly.level === combined.level ? "boundaries" : "mixed";
}

/** Preview the documented examples with a person present, without applying the draft. */
export function settingsExampleThresholdIsolation(
  saved: unknown,
  draft: unknown,
): SettingsExampleThresholdIsolation {
  const full = scoreSettingsExampleCalibration(saved, draft);
  if (!full.valid) return full;

  // Both passes validate and score the same five examples in documentation order.
  const { currentSettings, proposedSettings } = full;
  const isolated = scoreSettingsExampleCalibration(
    { ...currentSettings, multiplier: proposedSettings.multiplier },
    { ...proposedSettings, multiplier: currentSettings.multiplier },
  );
  if (!isolated.valid) return isolated;

  const options = { estimate: false, personPresent: true };
  const rows = full.rows.map(({ example, current, proposed }, index) => {
    const single = isolated.rows[index];
    const outcomes = {
      saved: describeScore(current, options),
      multiplierOnly: describeScore(single.current, options),
      boundariesOnly: describeScore(single.proposed, options),
      combined: describeScore(proposed, options),
    };
    return { example, ...outcomes, effect: levelEffect(outcomes) };
  });
  return { valid: true, rows, problems: [] };
}

function warningCell(warning: ScoreWarning): ViewNode {
  return el("td", {}, `${warning.score} — ${warning.label}`);
}

export function settingsExampleThresholdIsolationSection(
  saved: unknown,
  draft: unknown,
): ViewNode {
  const result = settingsExampleThresholdIsolation(saved, draft);
  const title = "How the draft affects hypothetical load examples";
  return el(
    "section",
    { "aria-label": title },
    el("h2", {}, title),
    el("p", {}, "This preview leaves your active settings unchanged."),
    result.valid
      ? el(
          "table",
          {},
          el(
            "thead",
            {},
            el(
              "tr",
              {},
              el("th", { scope: "col" }, "Example"),
              el("th", { scope: "col" }, "Saved settings"),
              el("th", { scope: "col" }, "Multiplier only"),
              el("th", { scope: "col" }, "Boundaries only"),
              el("th", { scope: "col" }, "Both changes"),
              el("th", { scope: "col" }, "What changes the warning level?"),
            ),
          ),
          el(
            "tbody",
            {},
            ...result.rows.map((row) =>
              el(
                "tr",
                {},
                el("th", { scope: "row" }, row.example),
                warningCell(row.saved),
                warningCell(row.multiplierOnly),
                warningCell(row.boundariesOnly),
                warningCell(row.combined),
                el("td", {}, explanations[row.effect]),
              ),
            ),
          ),
        )
      : el(
          "ul",
          { class: "error", role: "alert" },
          ...result.problems.map((problem) => el("li", {}, problem)),
        ),
  );
}

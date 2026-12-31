import {
  checkScoreSettings,
  scoreWithSettings,
  type ScoreSettings,
  type SettingsCheck,
} from "../../core/src/score-settings.ts";
import type { LoadScore, LoadScoreInput } from "../../core/src/load-score.ts";
import { el, type ViewNode } from "./picker-view.ts";

export type ScoreCollisionExample = {
  name: string;
  input: Omit<LoadScoreInput, "multiplier">;
};

type ScoredCollisionExample = {
  name: string;
  countShare: number;
  spaceShare: number | null;
  score: LoadScore;
};

export type ScoreSettingsRoundingCollision =
  | {
      valid: true;
      readOnly: true;
      savedSettings: ScoreSettings;
      proposedSettings: ScoreSettings;
      saved: [ScoredCollisionExample, ScoredCollisionExample];
      proposed: [ScoredCollisionExample, ScoredCollisionExample];
      savedShareDisplay: boolean;
      proposedShareDisplay: boolean;
      multiplierChanged: boolean;
      multiplierSeparatesDisplay: boolean;
      explanation: string;
      problems: [];
    }
  | {
      valid: false;
      readOnly: true;
      saved: [];
      proposed: [];
      problems: string[];
      explanation: string;
    };

function check(value: unknown, label: string): SettingsCheck {
  const result = checkScoreSettings(value);
  return result.ok
    ? result
    : {
        ok: false,
        problems: result.problems.map((problem) => `${label}: ${problem}`),
      };
}

function scoreExample(
  example: ScoreCollisionExample,
  settings: ScoreSettings,
): ScoredCollisionExample {
  const score = scoreWithSettings(example.input, settings);
  return {
    name: example.name,
    countShare: score.itemCount / 2,
    spaceShare:
      score.percentUsed === null
        ? null
        : (settings.multiplier * score.percentUsed) / 2,
    score,
  };
}

/** Compare two supplied loads under saved and proposed settings without writing. */
export function compareScoreSettingsRoundingCollision(
  examples: readonly [ScoreCollisionExample, ScoreCollisionExample],
  saved: unknown,
  proposed: unknown,
): ScoreSettingsRoundingCollision {
  const savedCheck = check(saved, "Saved settings");
  const proposedCheck = check(proposed, "Proposed settings");
  const problems = [
    ...(!savedCheck.ok ? savedCheck.problems : []),
    ...(!proposedCheck.ok ? proposedCheck.problems : []),
  ];
  if (!savedCheck.ok || !proposedCheck.ok) {
    return {
      valid: false,
      readOnly: true,
      saved: [],
      proposed: [],
      problems,
      explanation: "Correct the settings before comparing these loads.",
    };
  }

  const savedScores = examples.map((example) =>
    scoreExample(example, savedCheck.settings),
  ) as [ScoredCollisionExample, ScoredCollisionExample];
  const proposedScores = examples.map((example) =>
    scoreExample(example, proposedCheck.settings),
  ) as [ScoredCollisionExample, ScoredCollisionExample];
  const savedShareDisplay =
    savedScores[0].score.level !== null &&
    savedScores[1].score.level !== null &&
    savedScores[0].score.display === savedScores[1].score.display;
  const proposedShareDisplay =
    proposedScores[0].score.level !== null &&
    proposedScores[1].score.level !== null &&
    proposedScores[0].score.display === proposedScores[1].score.display;
  const multiplierChanged =
    savedCheck.settings.multiplier !== proposedCheck.settings.multiplier;
  const multiplierSeparatesDisplay =
    multiplierChanged && savedShareDisplay && !proposedShareDisplay;

  return {
    valid: true,
    readOnly: true,
    savedSettings: { ...savedCheck.settings },
    proposedSettings: { ...proposedCheck.settings },
    saved: savedScores,
    proposed: proposedScores,
    savedShareDisplay,
    proposedShareDisplay,
    multiplierChanged,
    multiplierSeparatesDisplay,
    explanation:
      savedScores.some(({ score }) => score.level === null) ||
      proposedScores.some(({ score }) => score.level === null)
        ? "Capacity is unknown for at least one load, so its score and any collision cannot be shown."
        : savedShareDisplay
          ? "Both loads round to the same displayed score under saved settings. A threshold change can change their level labels, but cannot distinguish these equal displays."
          : "These loads already have different displayed scores under saved settings.",
    problems: [],
  };
}

function levelLabel(level: LoadScore["level"]): string {
  switch (level) {
    case "good":
      return "Good";
    case "warning":
      return "Warning";
    case "slow-down":
      return "Slow down";
    case "strong-warning":
      return "Strong warning";
    case null:
      return "Unknown";
  }
}

function scoreCell(row: ScoredCollisionExample): ViewNode {
  return el(
    "td",
    {},
    `${row.score.display} — ${levelLabel(row.score.level)}; count share ${row.countShare}; space share ${row.spaceShare === null ? "unknown" : row.spaceShare}`,
  );
}

export function scoreSettingsRoundingCollisionSection(
  examples: readonly [ScoreCollisionExample, ScoreCollisionExample],
  saved: unknown,
  proposed: unknown,
): ViewNode {
  const preview = compareScoreSettingsRoundingCollision(
    examples,
    saved,
    proposed,
  );
  const body: ViewNode[] = [
    el("h2", {}, "Compare loads that round to the same score"),
  ];

  if (!preview.valid) {
    body.push(
      el("p", {}, preview.explanation),
      el(
        "ul",
        { class: "error", role: "alert" },
        ...preview.problems.map((problem) => el("li", {}, problem)),
      ),
    );
    return el(
      "section",
      { "aria-label": "Score rounding collision preview" },
      ...body,
    );
  }

  body.push(
    el("p", {}, preview.explanation),
    el(
      "p",
      {},
      preview.saved.some(({ score }) => score.level === null) ||
        preview.proposed.some(({ score }) => score.level === null)
        ? "Capacity is unknown, so no score collision can be shown."
        : preview.savedShareDisplay
          ? "The saved display is shared by both loads; there is no precise threshold between identical displayed values."
          : "The saved displays differ, so these examples are already distinguishable.",
    ),
    el(
      "table",
      {},
      el(
        "thead",
        {},
        el(
          "tr",
          {},
          el("th", { scope: "col" }, "Load"),
          el("th", { scope: "col" }, "Saved"),
          el("th", { scope: "col" }, "Proposed"),
        ),
      ),
      el(
        "tbody",
        {},
        ...preview.saved.map((row, index) =>
          el(
            "tr",
            {},
            el("th", { scope: "row" }, row.name),
            scoreCell(row),
            scoreCell(preview.proposed[index]!),
          ),
        ),
      ),
    ),
    ...(preview.saved.some(({ score }) => score.level === null) ||
    preview.proposed.some(({ score }) => score.level === null)
      ? []
      : [
          el(
            "p",
            {},
            preview.multiplierSeparatesDisplay
              ? "The proposed multiplier separates the displayed scores."
              : preview.savedShareDisplay
                ? preview.multiplierChanged
                  ? "The proposed multiplier does not separate the displayed scores."
                  : "The multiplier is unchanged, so the displayed scores stay together."
                : preview.proposedShareDisplay
                  ? "The proposed multiplier brings the displayed scores together."
                  : "The displayed scores are already distinct and remain distinct.",
          ),
        ]),
    el(
      "p",
      {},
      "When capacity is unknown, the score and level are shown as unknown. Invalid settings are reported before either load is scored. This preview does not save settings.",
    ),
  );
  return el(
    "section",
    { "aria-label": "Score rounding collision preview" },
    ...body,
  );
}

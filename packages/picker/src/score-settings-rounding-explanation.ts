import {
  checkScoreSettings,
  scoreWithSettings,
  type ScoreSettings,
  type SettingsCheck,
} from "../../core/src/score-settings.ts";
import { el, type ViewNode } from "./picker-view.ts";

export type ScoreCutoffKey = "warning" | "slowDown" | "strongWarning";

export type RoundingExample = {
  readonly rawScore: number;
  readonly display: string;
  readonly label: string;
  readonly attainable: boolean;
};

export type ScoreCutoffExplanation = {
  readonly key: ScoreCutoffKey;
  readonly label: string;
  readonly cutoff: number;
  readonly examples: readonly RoundingExample[];
};

export type ScoreSettingsRoundingExplanation =
  | {
      readonly valid: true;
      readonly readOnly: true;
      readonly settings: ScoreSettings;
      readonly cutoffs: readonly ScoreCutoffExplanation[];
      readonly problems: [];
    }
  | {
      readonly valid: false;
      readonly readOnly: true;
      readonly settings: null;
      readonly cutoffs: [];
      readonly problems: string[];
    };

const CUTOFFS: readonly {
  key: ScoreCutoffKey;
  label: string;
}[] = [
  { key: "warning", label: "Warning" },
  { key: "slowDown", label: "Slow down" },
  { key: "strongWarning", label: "Strong warning" },
];

function checkDraft(value: unknown): SettingsCheck {
  return checkScoreSettings(value);
}

function exampleAtRawScore(
  rawScore: number,
  settings: ScoreSettings,
): RoundingExample {
  // One loaded tool contributes 0.5 points; tokens supply the remainder.
  const capacity = 100_000;
  const exactTokens =
    ((rawScore * 2 - 1) * capacity) / (settings.multiplier * 100);
  if (exactTokens < 0) {
    return {
      rawScore,
      display: "unattainable",
      label: "unattainable",
      attainable: false,
    };
  }
  const tokens = Math.ceil(exactTokens * 1_000_000) / 1_000_000;
  const score = scoreWithSettings(
    {
      items: [
        {
          kind: "tool",
          tokens,
          loaded: true,
          definitionInContext: true,
        },
      ],
      totalContext: capacity,
    },
    settings,
  );
  return {
    rawScore: score.rawScore ?? rawScore,
    display: score.display,
    label: score.level ?? "Unknown",
    attainable: true,
  };
}

/** Preview displayed-score boundaries without writing settings anywhere. */
export function explainScoreSettingsRounding(
  draft: unknown,
): ScoreSettingsRoundingExplanation {
  const checked = checkDraft(draft);
  if (!checked.ok) {
    return {
      valid: false,
      readOnly: true,
      settings: null,
      cutoffs: [],
      problems: checked.problems,
    };
  }

  const settings = checked.settings;
  const cutoffs = CUTOFFS.map(({ key, label }) => {
    const cutoff = settings[key];
    const examples = [-0.08, -0.05, 0.08].map((offset) =>
      exampleAtRawScore(cutoff + offset, settings),
    );
    return { key, label, cutoff, examples };
  });

  return {
    valid: true,
    readOnly: true,
    settings: { ...settings },
    cutoffs,
    problems: [],
  };
}

export function scoreSettingsRoundingExplanationSection(
  draft: unknown,
): ViewNode {
  const preview = explainScoreSettingsRounding(draft);
  const body: ViewNode[] = [
    el("h2", {}, "Why a warning starts at this displayed score"),
    el(
      "p",
      {},
      "The score is rounded half up to one decimal place first. The label is then chosen from that displayed value, so a tie that rounds to the cutoff starts the level.",
    ),
  ];

  if (!preview.valid) {
    body.push(
      el(
        "ul",
        { class: "error", role: "alert" },
        ...preview.problems.map((problem) => el("li", {}, problem)),
      ),
    );
  } else {
    body.push(
      el(
        "table",
        {},
        el(
          "thead",
          {},
          el(
            "tr",
            {},
            el("th", { scope: "col" }, "Cutoff"),
            el("th", { scope: "col" }, "Limit"),
            el("th", { scope: "col" }, "Adjacent displayed score"),
            el("th", { scope: "col" }, "Resulting label"),
          ),
        ),
        el(
          "tbody",
          {},
          ...preview.cutoffs.flatMap((cutoff) =>
            cutoff.examples.map((example, index) =>
              el(
                "tr",
                {},
                ...(index === 0
                  ? [el("th", { scope: "rowgroup" }, cutoff.label)]
                  : [el("td", {}, cutoff.label)]),
                el("td", {}, String(cutoff.cutoff)),
                el("td", {}, example.display),
                el("td", {}, example.label),
              ),
            ),
          ),
        ),
      ),
    );
  }

  return el(
    "section",
    { "aria-label": "Score settings rounding explanation" },
    ...body,
  );
}

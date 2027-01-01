import {
  checkScoreSettings,
  scoreWithSettings,
  type ScoreSettings,
} from "../../core/src/score-settings.ts";
import type { LoadScore, LoadScoreInput } from "../../core/src/load-score.ts";
import { el, type ViewNode } from "./picker-view.ts";

type Example = {
  name: string;
  input: Omit<LoadScoreInput, "multiplier">;
};

export type ScoreSettingsImpactRow = {
  example: string;
  current: LoadScore;
  draft: LoadScore;
  levelChanged: boolean;
  onlyLevelChanged: boolean;
  newConfirmationRequired: boolean;
};

export type ScoreSettingsImpactTable =
  | {
      valid: true;
      readOnly: true;
      currentSettings: ScoreSettings;
      draftSettings: ScoreSettings;
      rows: ScoreSettingsImpactRow[];
      problems: [];
    }
  | { valid: false; readOnly: true; rows: []; problems: string[] };

function tools(count: number, tokens: number) {
  return Array.from({ length: count }, () => ({
    kind: "tool" as const,
    tokens,
    loaded: true,
  }));
}

const EXAMPLES: readonly Example[] = [
  {
    name: "20 tools of 900 tokens | 1M, at the start",
    input: { items: tools(20, 900), totalContext: 1_000_000 },
  },
  {
    name: "20 tools of 300 tokens | 200K, at the start",
    input: { items: tools(20, 300), totalContext: 200_000 },
  },
  {
    name: "20 tools of 900 tokens | 200K, at the start",
    input: { items: tools(20, 900), totalContext: 200_000 },
  },
  {
    name: "20 tools of 300 tokens | 32K, at the start",
    input: { items: tools(20, 300), totalContext: 32_000 },
  },
  {
    name: "20 tools of 900 tokens | 60K free, later in a session",
    input: { items: tools(20, 900), freeContext: 60_000 },
  },
  { name: "Context capacity unknown", input: { items: tools(1, 100) } },
];

/** Compare current preferences with a validated draft without saving either. */
export function compareScoreSettingsImpactTable(
  current: unknown,
  draft: unknown,
): ScoreSettingsImpactTable {
  const currentCheck = checkScoreSettings(current);
  const draftCheck = checkScoreSettings(draft);
  const problems = [
    ...(!currentCheck.ok
      ? currentCheck.problems.map((problem) => `Current settings: ${problem}`)
      : []),
    ...(!draftCheck.ok
      ? draftCheck.problems.map((problem) => `Draft settings: ${problem}`)
      : []),
  ];
  if (!currentCheck.ok || !draftCheck.ok) {
    return { valid: false, readOnly: true, rows: [], problems };
  }

  const rows = EXAMPLES.map(({ name, input }) => {
    const currentScore = scoreWithSettings(input, currentCheck.settings);
    const draftScore = scoreWithSettings(input, draftCheck.settings);
    const levelChanged = currentScore.level !== draftScore.level;
    return {
      example: name,
      current: currentScore,
      draft: draftScore,
      levelChanged,
      onlyLevelChanged:
        levelChanged && currentScore.display === draftScore.display,
      newConfirmationRequired:
        draftScore.level === "strong-warning" &&
        currentScore.level !== "strong-warning",
    };
  });

  return {
    valid: true,
    readOnly: true,
    currentSettings: { ...currentCheck.settings },
    draftSettings: { ...draftCheck.settings },
    rows,
    problems: [],
  };
}

function levelName(level: LoadScore["level"]): string {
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

function displayed(score: LoadScore): string {
  return `${score.display} — ${levelName(score.level)}`;
}

export function scoreSettingsImpactTableSection(
  current: unknown,
  draft: unknown,
): ViewNode {
  const comparison = compareScoreSettingsImpactTable(current, draft);
  const body: ViewNode[] = [
    el("h2", {}, "Compare current and draft score settings"),
  ];
  if (!comparison.valid) {
    body.push(
      el(
        "ul",
        { class: "error", role: "alert" },
        ...comparison.problems.map((problem) => el("li", {}, problem)),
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
            el("th", { scope: "col" }, "Example"),
            el("th", { scope: "col" }, "Current score and level"),
            el("th", { scope: "col" }, "Draft score and level"),
            el("th", { scope: "col" }, "Impact"),
          ),
        ),
        el(
          "tbody",
          {},
          ...comparison.rows.map((row) =>
            el(
              "tr",
              {},
              el("th", { scope: "row" }, row.example),
              el("td", {}, displayed(row.current)),
              el("td", {}, displayed(row.draft)),
              el(
                "td",
                {},
                row.newConfirmationRequired
                  ? "Confirmation newly required"
                  : row.onlyLevelChanged
                    ? "Only the level changed"
                    : row.levelChanged
                      ? "Score and level changed"
                      : "No level change",
              ),
            ),
          ),
        ),
      ),
      el(
        "p",
        {},
        "This comparison is read-only. The draft is not saved or applied.",
      ),
    );
  }
  return el(
    "section",
    { "aria-label": "Score settings impact comparison" },
    ...body,
  );
}

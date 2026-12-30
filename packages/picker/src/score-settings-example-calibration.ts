import {
  checkScoreSettings,
  scoreWithSettings,
  type ScoreSettings,
  type SettingsCheck,
} from "../../core/src/score-settings.ts";
import type { LoadScore, LoadScoreInput } from "../../core/src/load-score.ts";
import { el, type ViewNode } from "./picker-view.ts";

type Example = {
  name: string;
  input: Omit<LoadScoreInput, "multiplier">;
};

type CalibrationRow = {
  example: string;
  current: LoadScore;
  proposed: LoadScore;
  levelChanged: boolean;
};

export type ScoreSettingsExampleCalibration =
  | {
      valid: true;
      currentSettings: ScoreSettings;
      proposedSettings: ScoreSettings;
      rows: CalibrationRow[];
      problems: [];
    }
  | {
      valid: false;
      rows: [];
      problems: string[];
    };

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
];

function checked(value: unknown, label: string): SettingsCheck {
  const result = checkScoreSettings(value);
  return result.ok
    ? result
    : {
        ok: false,
        problems: result.problems.map((problem) => `${label}: ${problem}`),
      };
}

export function scoreSettingsExampleCalibration(
  current: unknown,
  proposed: unknown,
): ScoreSettingsExampleCalibration {
  const currentCheck = checked(current, "Current settings");
  if (!currentCheck.ok) {
    return {
      valid: false,
      rows: [],
      problems: currentCheck.problems,
    };
  }
  const proposedCheck = checked(proposed, "Proposed settings");
  if (!proposedCheck.ok) {
    return {
      valid: false,
      rows: [],
      problems: proposedCheck.problems,
    };
  }

  const rows = EXAMPLES.map(({ name, input }) => {
    const currentScore = scoreWithSettings(input, currentCheck.settings);
    const proposedScore = scoreWithSettings(input, proposedCheck.settings);
    return {
      example: name,
      current: currentScore,
      proposed: proposedScore,
      levelChanged: currentScore.level !== proposedScore.level,
    };
  });

  return {
    valid: true,
    currentSettings: { ...currentCheck.settings },
    proposedSettings: { ...proposedCheck.settings },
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

export function scoreSettingsExampleCalibrationSection(
  current: unknown,
  proposed: unknown,
): ViewNode {
  const calibration = scoreSettingsExampleCalibration(current, proposed);
  const body: ViewNode[] = [
    el("h2", {}, "Review proposed settings against worked examples"),
  ];

  if (!calibration.valid) {
    body.push(
      el(
        "ul",
        { class: "error", role: "alert" },
        ...calibration.problems.map((problem) => el("li", {}, problem)),
      ),
    );
    return el(
      "section",
      { "aria-label": "Score settings example calibration" },
      ...body,
    );
  }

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
          el("th", { scope: "col" }, "Worked example"),
          el("th", { scope: "col" }, "Current display and level"),
          el("th", { scope: "col" }, "Proposed display and level"),
          el("th", { scope: "col" }, "Level change"),
        ),
      ),
      el(
        "tbody",
        {},
        ...calibration.rows.map((row) =>
          el(
            "tr",
            {},
            el("th", { scope: "row" }, row.example),
            el(
              "td",
              {},
              `${row.current.display} — ${levelName(row.current.level)}`,
            ),
            el(
              "td",
              {},
              `${row.proposed.display} — ${levelName(row.proposed.level)}`,
            ),
            el("td", {}, row.levelChanged ? "Yes" : "No"),
          ),
        ),
      ),
    ),
  );
  return el(
    "section",
    { "aria-label": "Score settings example calibration" },
    ...body,
  );
}

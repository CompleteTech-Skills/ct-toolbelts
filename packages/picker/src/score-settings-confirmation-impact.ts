import {
  scoreWithSettings,
  type ScoreSettings,
} from "../../core/src/score-settings.ts";
import type { LoadScore, LoadScoreInput } from "../../core/src/load-score.ts";
import { el, type ActionValues, type ViewNode } from "./picker-view.ts";
import { readScoreSettings } from "./score-settings-view.ts";
import { describeScore, type ScoreWarning } from "./score-warning.ts";

type Example = {
  name: string;
  input: Omit<LoadScoreInput, "multiplier">;
};

type Confirmation = "none" | "click" | "waiting";
type Impact = "starts" | "stops" | "unchanged" | "unknown";

export type ScoreSettingsConfirmationImpactRow = {
  example: string;
  saved: LoadScore;
  proposed: LoadScore;
  savedWarning: ScoreWarning;
  proposedWarning: ScoreWarning;
  waiting: { saved: Confirmation; proposed: Confirmation };
  click: { saved: Confirmation; proposed: Confirmation };
  impact: Impact;
};

export type ScoreSettingsConfirmationImpact =
  | {
      valid: true;
      savedSettings: ScoreSettings;
      proposedSettings: ScoreSettings;
      rows: ScoreSettingsConfirmationImpactRow[];
      problems: [];
    }
  | { valid: false; rows: []; problems: string[] };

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
  {
    name: "9,784 tokens | 100K, rounds half up",
    input: {
      items: [{ kind: "tool", tokens: 9_784, loaded: true }],
      totalContext: 100_000,
    },
  },
  {
    name: "Context capacity unknown",
    input: { items: tools(1, 100) },
  },
];

function warning(score: LoadScore, personPresent: boolean): ScoreWarning {
  return describeScore(score, { estimate: false, personPresent });
}

function transitionImpact(
  oldWaiting: Confirmation,
  newWaiting: Confirmation,
  oldClick: Confirmation,
  newClick: Confirmation,
): Impact {
  if (
    oldWaiting === "none" &&
    newWaiting === "none" &&
    oldClick === "none" &&
    newClick === "none"
  ) {
    return "unchanged";
  }
  const oldNeedsConfirmation = oldWaiting !== "none" || oldClick !== "none";
  const newNeedsConfirmation = newWaiting !== "none" || newClick !== "none";
  if (!oldNeedsConfirmation && newNeedsConfirmation) return "starts";
  if (oldNeedsConfirmation && !newNeedsConfirmation) return "stops";
  return "unchanged";
}

export function scoreSettingsConfirmationImpact(
  saved: unknown,
  draft: ActionValues,
): ScoreSettingsConfirmationImpact {
  const savedCheck = readScoreSettings(
    Object.fromEntries(
      Object.entries(
        saved !== null && typeof saved === "object"
          ? (saved as Record<string, unknown>)
          : {},
      ).map(([key, value]) => [key, [String(value)]]),
    ),
  );
  if (!savedCheck.ok) {
    return {
      valid: false,
      rows: [],
      problems: savedCheck.problems.map(
        (problem) => `Saved settings: ${problem}`,
      ),
    };
  }
  const proposedCheck = readScoreSettings(draft);
  if (!proposedCheck.ok) {
    return { valid: false, rows: [], problems: proposedCheck.problems };
  }

  const rows = EXAMPLES.map(({ name, input }) => {
    const savedScore = scoreWithSettings(input, savedCheck.settings);
    const proposedScore = scoreWithSettings(input, proposedCheck.settings);
    const savedWarning = warning(savedScore, false);
    const proposedWaiting = warning(proposedScore, false);
    const proposedClick = warning(proposedScore, true);
    const savedClick = warning(savedScore, true);
    const isUnknown = savedScore.level === null || proposedScore.level === null;
    return {
      example: name,
      saved: savedScore,
      proposed: proposedScore,
      savedWarning,
      proposedWarning: proposedWaiting,
      waiting: {
        saved: savedWarning.confirm,
        proposed: proposedWaiting.confirm,
      },
      click: {
        saved: savedClick.confirm,
        proposed: proposedClick.confirm,
      },
      impact: isUnknown
        ? ("unknown" as const)
        : transitionImpact(
            savedWarning.confirm,
            proposedWaiting.confirm,
            savedClick.confirm,
            proposedClick.confirm,
          ),
    };
  });

  return {
    valid: true,
    savedSettings: { ...savedCheck.settings },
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

function confirmationName(value: Confirmation): string {
  switch (value) {
    case "none":
      return "No confirmation";
    case "click":
      return "Click confirmation";
    case "waiting":
      return "Waiting request";
  }
}

function impactName(impact: Impact): string {
  switch (impact) {
    case "starts":
      return "Starts confirmation";
    case "stops":
      return "Stops confirmation";
    case "unchanged":
      return "Unchanged";
    case "unknown":
      return "Unknown context";
  }
}

export function scoreSettingsConfirmationImpactSection(
  saved: unknown,
  draft: ActionValues,
): ViewNode {
  const result = scoreSettingsConfirmationImpact(saved, draft);
  const body: ViewNode[] = [
    el("h2", {}, "Confirmation impact of proposed score settings"),
  ];
  if (!result.valid) {
    body.push(
      el(
        "ul",
        { class: "error", role: "alert" },
        ...result.problems.map((problem) => el("li", {}, problem)),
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
            el("th", { scope: "col" }, "Example load"),
            el("th", { scope: "col" }, "Saved display and level"),
            el("th", { scope: "col" }, "Proposed display and level"),
            el("th", { scope: "col" }, "Nobody present"),
            el("th", { scope: "col" }, "Someone present"),
            el("th", { scope: "col" }, "Impact"),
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
              el(
                "td",
                {},
                `${row.saved.display} — ${levelName(row.saved.level)}`,
              ),
              el(
                "td",
                {},
                `${row.proposed.display} — ${levelName(row.proposed.level)}`,
              ),
              el(
                "td",
                {},
                `${confirmationName(row.waiting.saved)} → ${confirmationName(row.waiting.proposed)}`,
              ),
              el(
                "td",
                {},
                `${confirmationName(row.click.saved)} → ${confirmationName(row.click.proposed)}`,
              ),
              el("td", {}, impactName(row.impact)),
            ),
          ),
        ),
      ),
    );
  }
  return el(
    "section",
    { "aria-label": "Score settings confirmation impact" },
    ...body,
  );
}

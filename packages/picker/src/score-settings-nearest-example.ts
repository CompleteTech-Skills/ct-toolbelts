import {
  checkScoreSettings,
  scoreWithSettings,
  type ScoreSettings,
  type SettingsCheck,
} from "../../core/src/score-settings.ts";
import type { LoadScore, LoadScoreInput } from "../../core/src/load-score.ts";

type DocumentedExample = {
  name: string;
  input: Omit<LoadScoreInput, "multiplier">;
};

type ScoredExample = {
  name: string;
  context: string;
  score: LoadScore;
};

type Boundary = {
  key: "warning" | "slowDown" | "strongWarning";
  label: string;
  limit: number;
  below: ScoredExample[];
  belowLabel: string;
  equal: ScoredExample[];
  equalLabel: string;
  above: ScoredExample[];
  aboveLabel: string;
};

export type ScoreSettingsNearestExamples =
  | {
      valid: true;
      settings: ScoreSettings;
      contextLabel: "Documented worked examples (not current session data)";
      examples: ScoredExample[];
      boundaries: Boundary[];
      problems: [];
    }
  | {
      valid: false;
      contextLabel: "Documented worked examples (not current session data)";
      examples: [];
      boundaries: [];
      problems: string[];
    };

const CONTEXT_LABEL =
  "Documented worked examples (not current session data)" as const;

function tools(count: number, tokens: number) {
  return Array.from({ length: count }, () => ({
    kind: "tool" as const,
    tokens,
    loaded: true,
  }));
}

const EXAMPLES: readonly DocumentedExample[] = [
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
    input: { items: tools(20, 300), freeContext: 32_000 },
  },
  {
    name: "20 tools of 900 tokens | 60K free, later in a session",
    input: { items: tools(20, 900), freeContext: 60_000 },
  },
];

const LIMITS = [
  { key: "warning", label: "Warning limit" },
  { key: "slowDown", label: "Slow down limit" },
  { key: "strongWarning", label: "Strong warning limit" },
] as const;

function checked(value: unknown): SettingsCheck {
  const result = checkScoreSettings(value);
  if (result.ok) return result;
  return {
    ok: false,
    problems: result.problems.map((problem) => `Proposed settings: ${problem}`),
  };
}

function nearest(
  examples: ScoredExample[],
  boundary: number,
  side: "below" | "above",
) {
  const eligible = examples.filter(({ score }) =>
    side === "below"
      ? Number(score.display) < boundary
      : Number(score.display) > boundary,
  );
  if (eligible.length === 0) return [];
  const distance = Math.min(
    ...eligible.map(({ score }) => Math.abs(Number(score.display) - boundary)),
  );
  return eligible.filter(
    ({ score }) => Math.abs(Number(score.display) - boundary) === distance,
  );
}

export function scoreSettingsNearestExamples(
  proposed: unknown,
): ScoreSettingsNearestExamples {
  const proposedCheck = checked(proposed);
  if (!proposedCheck.ok) {
    return {
      valid: false,
      contextLabel: CONTEXT_LABEL,
      examples: [],
      boundaries: [],
      problems: proposedCheck.problems,
    };
  }

  const examples = EXAMPLES.map(({ name, input }) => ({
    name,
    context: CONTEXT_LABEL,
    score: scoreWithSettings(input, proposedCheck.settings),
  }));
  const boundaries = LIMITS.map(({ key, label }) => {
    const limit = proposedCheck.settings[key];
    const below = nearest(examples, limit, "below");
    const equal = examples.filter(
      ({ score }) => Number(score.display) === limit,
    );
    const above = nearest(examples, limit, "above");
    return {
      key,
      label,
      limit,
      below,
      belowLabel:
        below.length > 0
          ? "Nearest example below"
          : "No example below this boundary",
      equal,
      equalLabel:
        equal.length > 0
          ? "Example exactly at this boundary"
          : "No example exactly at this boundary",
      above,
      aboveLabel:
        above.length > 0
          ? "Nearest example above"
          : "No example above this boundary",
    };
  });

  return {
    valid: true,
    settings: { ...proposedCheck.settings },
    contextLabel: CONTEXT_LABEL,
    examples,
    boundaries,
    problems: [],
  };
}

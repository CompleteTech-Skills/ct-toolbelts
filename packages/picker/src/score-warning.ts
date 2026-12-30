import type { LoadScore, LoadScoreLevel } from "../../core/src/load-score.ts";

export type ScoreWarning = {
  score: string;
  level: LoadScoreLevel | null;
  label: string;
  symbol: string;
  message: string | null;
  note: string | null;
  confirm: "none" | "click" | "waiting";
};

const labels: Record<LoadScoreLevel, string> = {
  good: "Good",
  warning: "Warning",
  "slow-down": "Slow down",
  "strong-warning": "Strong warning",
};

const symbols: Record<LoadScoreLevel, string> = {
  good: "+",
  warning: "!",
  "slow-down": ">",
  "strong-warning": "!!",
};

const slowMessage =
  "Hey bro, slow down. This may not perform as well as you think.";

export function describeScore(
  score: LoadScore,
  options: { estimate: boolean; personPresent: boolean },
): ScoreWarning {
  const estimateNote = options.estimate
    ? "Estimate: the agent did not report its context size."
    : null;

  if (score.level === null) {
    const notes = [
      "The context size is not known, so there is no score.",
      estimateNote,
    ].filter((note): note is string => note !== null);
    return {
      score: "unknown",
      level: null,
      label: "Unknown",
      symbol: "?",
      message: null,
      note: notes.join(" "),
      confirm: "none",
    };
  }

  const message =
    score.level === "warning"
      ? "Results may suffer with this much loaded."
      : score.level === "slow-down" || score.level === "strong-warning"
        ? slowMessage
        : null;

  return {
    score: score.display,
    level: score.level,
    label: labels[score.level],
    symbol: symbols[score.level],
    message,
    note: estimateNote,
    confirm:
      score.level !== "strong-warning"
        ? "none"
        : options.personPresent
          ? "click"
          : "waiting",
  };
}

export function mayLoad(warning: ScoreWarning, clicked: boolean): boolean {
  if (warning.confirm === "none") return true;
  if (warning.confirm === "click") return clicked === true;
  return false;
}

export function scoreWarningText(warning: ScoreWarning): string {
  return [warning.score, warning.label, warning.message, warning.note]
    .filter((part): part is string => part !== null)
    .join(" ");
}

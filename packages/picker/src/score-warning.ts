import type { LoadScore, LoadScoreLevel } from "../../core/src/load-score.ts";
import type { ScoreInputReport } from "../../core/src/usage-context-bridge.ts";

export type DescribeScoreOptions = {
  estimate: boolean;
  personPresent: boolean;
  usageBasis?: ScoreInputReport["usageBasis"];
  contextBasis?: ScoreInputReport["contextBasis"];
  usageEstimate?: boolean;
  contextEstimate?: boolean;
};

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

function buildEstimateNote(
  options: DescribeScoreOptions,
  contextUnavailable: boolean,
  knownZeroCapacity: boolean,
): string | null {
  const hasBreakdown =
    options.usageBasis !== undefined ||
    options.contextBasis !== undefined ||
    options.usageEstimate !== undefined ||
    options.contextEstimate !== undefined;

  if (!hasBreakdown) {
    if (knownZeroCapacity && options.estimate) {
      return "Estimate: some score inputs are estimated.";
    }
    return options.estimate
      ? "Estimate: the agent did not report its context size."
      : null;
  }

  const contextEstimated =
    options.contextEstimate ??
    (contextUnavailable ||
      options.contextBasis === "user-setting" ||
      options.contextBasis === "unknown" ||
      (options.contextBasis !== "free-space" &&
        options.contextBasis !== "total-window" &&
        options.estimate));

  const usageEstimated =
    options.usageEstimate ?? options.usageBasis === "estimated";

  const reasons: string[] = [];
  if (usageEstimated) {
    reasons.push("item sizes are estimated");
  }
  if (contextEstimated) {
    if (options.contextBasis === "user-setting") {
      reasons.push("context size uses your setting");
    } else if (options.contextBasis === "total-window") {
      reasons.push("free space is estimated from the reported window");
    } else if (options.contextBasis === "unknown") {
      reasons.push("context capacity is unknown");
    } else {
      reasons.push("the agent did not report its context size");
    }
  }

  if (reasons.length === 0) {
    return options.estimate
      ? "Estimate: some score inputs are estimated."
      : null;
  }
  return `Estimate: ${reasons.join(" and ")}.`;
}

export function describeScore(
  score: LoadScore,
  options: DescribeScoreOptions,
): ScoreWarning {
  const knownZeroCapacity = score.contextCapacity === 0;
  const estimateNote = buildEstimateNote(
    options,
    score.contextCapacity === null ||
      (score.contextCapacity === undefined && score.level === null),
    knownZeroCapacity,
  );

  if (score.level === null) {
    const notes = [
      knownZeroCapacity
        ? "No context space remains, so there is no score."
        : "The context size is not known, so there is no score.",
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

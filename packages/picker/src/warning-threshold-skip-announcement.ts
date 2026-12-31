import type { ScoreWarning } from "./score-warning.ts";

const LEVEL_ORDER: Readonly<Record<string, number>> = {
  good: 0,
  warning: 1,
  "slow-down": 2,
  "strong-warning": 3,
};

function confirmationAction(warning: ScoreWarning): string {
  if (warning.confirm === "click") {
    return "A person must confirm before loading.";
  }
  if (warning.confirm === "waiting") {
    return "Waiting for a person to confirm before loading.";
  }
  return "No confirmation click is required.";
}

function transitionDirection(
  previous: ScoreWarning,
  current: ScoreWarning,
): string {
  if (previous.level === null && current.level !== null) {
    return "became available";
  }
  if (previous.level !== null && current.level === null) {
    return "became unknown";
  }
  if (previous.level === null && current.level === null) {
    return "remained unknown";
  }

  const previousValue = Number(previous.score);
  const currentValue = Number(current.score);
  if (currentValue > previousValue) return "rose";
  if (currentValue < previousValue) return "fell";

  const previousOrder = LEVEL_ORDER[previous.level as string];
  const currentOrder = LEVEL_ORDER[current.level as string];
  if (currentOrder > previousOrder) return "rose";
  if (currentOrder < previousOrder) return "fell";
  return "stayed";
}

/** Announce only the latest score state after a refresh crosses warning levels. */
export function announceWarningThresholdSkip(
  previous: ScoreWarning,
  current: ScoreWarning,
): string | null {
  if (
    previous.score === current.score &&
    previous.level === current.level &&
    previous.label === current.label &&
    previous.message === current.message &&
    previous.note === current.note &&
    previous.confirm === current.confirm
  ) {
    return null;
  }

  const parts = [
    `Load score ${transitionDirection(previous, current)} from ${previous.score} ${previous.label} to ${current.score} ${current.label}.`,
  ];
  if (current.message !== null) parts.push(current.message);
  if (current.note !== null) parts.push(current.note);
  parts.push(confirmationAction(current));
  return parts.join(" ");
}

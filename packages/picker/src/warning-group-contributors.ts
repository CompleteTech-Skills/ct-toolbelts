import {
  calculateLoadScore,
  type LoadScore,
} from "../../core/src/load-score.ts";
import { calculateLoadScoreSequence } from "../../core/src/score-load-sequence.ts";
import { DEFAULT_SCORE_SETTINGS } from "../../core/src/score-settings.ts";
import { el, type PickerView } from "./picker-view.ts";
import { describeScore, type ScoreWarning } from "./score-warning.ts";
import { confirmationInstruction } from "./warning-confirmation-instructions.ts";
import type { WarningStepReviewInput } from "./warning-step-review.ts";

type Snapshot = {
  readonly warning: ScoreWarning;
  readonly itemCount: number;
  readonly tokensUsed: number;
};

type Crossing = {
  readonly step: number;
  readonly name: string;
  readonly limits: readonly number[];
  readonly prior: Snapshot;
  readonly current: Snapshot;
  readonly addedItems: number;
  readonly addedTokens: number;
};

export type WarningGroupContributors = {
  readonly initial: Snapshot;
  readonly alreadyReached: readonly number[];
  readonly crossings: readonly Crossing[];
  readonly final: Snapshot;
  readonly view: PickerView;
};

const list = new Intl.ListFormat("en");

function displayed({ warning }: Snapshot): string {
  return warning.level === null
    ? warning.label
    : `${warning.score} (${warning.label})`;
}

function quantity(count: number, unit: string): string {
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

function contributorView({
  initial,
  alreadyReached,
  crossings,
  final,
}: Omit<WarningGroupContributors, "view">): PickerView {
  const lines: string[] = [];
  if (alreadyReached.length) {
    lines.push(
      `The score had already reached ${list.format(alreadyReached.map(String))} before the preview. It was ${displayed(initial)} with ${quantity(initial.itemCount, "counted item")}.`,
    );
    if (
      initial.warning.message &&
      initial.warning.message !== final.warning.message
    ) {
      lines.push(initial.warning.message);
    }
  }
  for (const {
    step,
    name,
    limits,
    prior,
    current,
    addedItems,
    addedTokens,
  } of crossings) {
    lines.push(
      `Group ${step} (${name}) first reaches ${list.format(limits.map(String))}. It adds ${quantity(addedItems, "item")} and ${quantity(addedTokens, "token")}.`,
      `The score rises from ${displayed(prior)} to ${displayed(current)}. The item count rises from ${prior.itemCount} to ${current.itemCount}.`,
    );
    if (
      current.warning.message &&
      current.warning.message !== final.warning.message
    ) {
      lines.push(current.warning.message);
    }
  }
  const last = crossings.at(-1)?.current;
  if (!last && alreadyReached.length) lines.push("No new warning level.");
  if (
    last?.itemCount !== final.itemCount ||
    last.warning.score !== final.warning.score
  ) {
    lines.push(
      `Final score ${displayed(final)} with ${quantity(final.itemCount, "counted item")}.`,
    );
  }
  for (const text of [
    final.warning.message,
    final.warning.note,
    confirmationInstruction(final.warning),
  ]) {
    if (text) lines.push(text);
  }
  return {
    title: "What triggers warnings in this preview",
    body: lines.map((line) => el("p", {}, line)),
    announcement: lines.join(" "),
  };
}

/** Explain each first crossing once, even when one group reaches several limits. */
export function explainWarningGroupContributors({
  initial,
  groups,
  options,
}: WarningStepReviewInput): WarningGroupContributors {
  const sequence = calculateLoadScoreSequence({
    initial,
    groups: groups.map(({ name, items }) => {
      if (typeof name !== "string" || !name.trim()) {
        throw new TypeError("Each group name must be nonempty text");
      }
      return items;
    }),
  });
  const snapshot = (score: LoadScore): Snapshot => ({
    warning: describeScore(score, options),
    itemCount: score.itemCount,
    tokensUsed: score.tokensUsed,
  });

  const limitsByStep = new Map<number, number[]>();
  for (const key of ["warning", "slowDown", "strongWarning"] as const) {
    const step = sequence.firstReached[key];
    if (step === null) continue;
    const limits = limitsByStep.get(step) ?? [];
    limits.push(DEFAULT_SCORE_SETTINGS[key]);
    limitsByStep.set(step, limits);
  }

  const crossings: Crossing[] = [];
  for (const [step, limits] of limitsByStep) {
    if (step === 0) continue;
    const group = groups[step - 1];
    // Count additions as nonresidents, as in the sequence. Measuring the group
    // alone avoids losing small token amounts when subtracting large totals.
    const added = calculateLoadScore({
      items: group.items.map((item) => ({ ...item, resident: false })),
    });
    crossings.push({
      step,
      name: group.name,
      limits,
      prior: snapshot(sequence.steps[step - 2]?.score ?? sequence.initial),
      current: snapshot(sequence.steps[step - 1].score),
      addedItems: added.itemCount,
      addedTokens: added.tokensUsed,
    });
  }
  const result = {
    initial: snapshot(sequence.initial),
    alreadyReached: limitsByStep.get(0) ?? [],
    crossings,
    final: snapshot(sequence.steps.at(-1)?.score ?? sequence.initial),
  };
  return { ...result, view: contributorView(result) };
}

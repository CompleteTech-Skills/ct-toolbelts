import type { LoadItem, LoadScoreInput } from "../../core/src/load-score.ts";
import { calculateLoadScoreSequence } from "../../core/src/score-load-sequence.ts";
import { DEFAULT_SCORE_SETTINGS } from "../../core/src/score-settings.ts";
import { el, type ViewElement } from "./picker-view.ts";
import {
  describeScore,
  type DescribeScoreOptions,
  type ScoreWarning,
} from "./score-warning.ts";
import { confirmationInstruction } from "./warning-confirmation-instructions.ts";

export type WarningStepReviewInput = {
  readonly initial: LoadScoreInput;
  readonly groups: readonly {
    readonly name: string;
    readonly items: readonly LoadItem[];
  }[];
  readonly options: DescribeScoreOptions;
};

type Crossing = {
  readonly step: number;
  readonly name: string;
  readonly limits: readonly number[];
  readonly warning: ScoreWarning;
};

export type WarningStepReview = {
  readonly initial: ScoreWarning;
  readonly alreadyReached: readonly number[];
  readonly crossings: readonly Crossing[];
  readonly final: ScoreWarning;
  readonly section: ViewElement;
};

const limitsInOrder = ["warning", "slowDown", "strongWarning"] as const;
const list = new Intl.ListFormat("en");

function scoreLine(title: string, warning: ScoreWarning): string {
  const score = warning.level === null ? "" : ` ${warning.score}`;
  return `${title}${score} (${warning.symbol} ${warning.label}).`;
}

function reviewSection(
  initial: ScoreWarning,
  alreadyReached: readonly number[],
  crossings: readonly Crossing[],
  final: ScoreWarning,
): ViewElement {
  const title = "Warning levels for the proposed load";
  const start = alreadyReached.length
    ? ` Already reached ${list.format(alreadyReached.map(String))}.`
    : "";
  const body = [
    el("h2", {}, title),
    el("p", {}, scoreLine("Starting score", initial), start),
  ];
  if (initial.message && initial.message !== final.message) {
    body.push(el("p", {}, initial.message));
  }

  if (crossings.length) {
    body.push(
      el(
        "ul",
        {},
        ...crossings.map(({ step, name, limits, warning }) =>
          el(
            "li",
            {},
            `Group ${step} (`,
            name,
            `) first reaches ${list.format(limits.map(String))}. `,
            scoreLine("Score", warning),
            warning.message && warning.message !== final.message
              ? ` ${warning.message}`
              : "",
          ),
        ),
      ),
    );
  } else if (final.level !== null) {
    body.push(el("p", {}, "No new warning level."));
  }

  body.push(el("p", {}, scoreLine("Final score", final)));
  // All steps share one measurement. Show its note and the final instruction once.
  for (const text of [
    final.message,
    final.note,
    confirmationInstruction(final),
  ]) {
    if (text) body.push(el("p", {}, text));
  }
  return el("section", { "aria-label": title }, ...body);
}

/** Only the sequence scorer decides when a displayed limit is first reached. */
export function reviewWarningSteps({
  initial,
  groups,
  options,
}: WarningStepReviewInput): WarningStepReview {
  const sequence = calculateLoadScoreSequence({
    initial,
    groups: groups.map(({ name, items }) => {
      if (typeof name !== "string" || !name.trim()) {
        throw new TypeError("Each group name must be nonempty text");
      }
      return items;
    }),
  });
  const limitsAt = (step: number) =>
    limitsInOrder
      .filter((key) => sequence.firstReached[key] === step)
      .map((key) => DEFAULT_SCORE_SETTINGS[key]);

  const starting = describeScore(sequence.initial, options);
  const alreadyReached = limitsAt(0);
  const crossings: Crossing[] = [];
  const firstSteps = limitsInOrder.map((key) => sequence.firstReached[key]);
  for (const step of new Set(firstSteps)) {
    if (step === null || step === 0) continue;
    crossings.push({
      step,
      name: groups[step - 1].name,
      limits: limitsAt(step),
      warning: describeScore(sequence.steps[step - 1].score, options),
    });
  }
  const final = describeScore(
    sequence.steps.at(-1)?.score ?? sequence.initial,
    options,
  );
  return {
    initial: starting,
    alreadyReached,
    crossings,
    final,
    section: reviewSection(starting, alreadyReached, crossings, final),
  };
}

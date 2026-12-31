import type { LoadScore } from "../../core/src/load-score.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";
import {
  describeScore,
  type DescribeScoreOptions,
  type ScoreWarning,
} from "./score-warning.ts";

export type WarningTransitionInput = {
  readonly prior: LoadScore;
  readonly current: LoadScore;
  /** The same warning settings and estimate labels apply to both snapshots. */
  readonly options: DescribeScoreOptions;
};

export type WarningTransitionCauses = {
  readonly priorWarning: ScoreWarning;
  readonly currentWarning: ScoreWarning;
  readonly section: ViewElement;
};

function quantityChange(name: string, prior: number, current: number): string {
  const priorText = formatQuantity(prior);
  const currentText = formatQuantity(current);
  if (prior === current) return `${name} stayed at ${priorText}.`;
  const direction = current > prior ? "rose" : "fell";
  return `${name} ${direction} from ${priorText} to ${currentText}.`;
}

function formatQuantity(value: number): string {
  const nearestInteger = Math.round(value);
  return Math.abs(value - nearestInteger) < 1e-9
    ? String(nearestInteger)
    : String(value);
}

function scoreSection(title: string, warning: ScoreWarning): ViewNode {
  const children: ViewNode[] = [
    el("p", {}, `${warning.symbol} ${warning.label}: ${warning.score}`),
  ];
  if (warning.message !== null) children.push(el("p", {}, warning.message));
  if (warning.note !== null) children.push(el("p", {}, warning.note));
  return el(
    "section",
    { "aria-label": title },
    el("h3", {}, title),
    ...children,
  );
}

export function describeWarningTransition(
  input: WarningTransitionInput,
): WarningTransitionCauses {
  const priorWarning = describeScore(input.prior, input.options);
  const currentWarning = describeScore(input.current, input.options);
  const availableSpace =
    input.prior.contextCapacity === null ||
    input.current.contextCapacity === null
      ? null
      : [input.prior.contextCapacity, input.current.contextCapacity];

  const changes = [
    quantityChange("items", input.prior.itemCount, input.current.itemCount),
    quantityChange("tokens", input.prior.tokensUsed, input.current.tokensUsed),
    availableSpace === null
      ? `available space is unknown${
          input.prior.contextCapacity === null &&
          input.current.contextCapacity === null
            ? " in both snapshots"
            : input.prior.contextCapacity === null
              ? " in the prior snapshot"
              : " in the current snapshot"
        }.`
      : quantityChange("available space", availableSpace[0], availableSpace[1]),
  ];

  const section = el(
    "section",
    { "aria-label": "Warning change inputs" },
    el("h2", {}, "Why the warning changed"),
    scoreSection("Prior warning", priorWarning),
    scoreSection("Current warning", currentWarning),
    el("ul", {}, ...changes.map((change) => el("li", {}, change))),
    el(
      "p",
      {},
      "These score inputs can change together; the warning change is not attributed to one input.",
    ),
  );

  return { priorWarning, currentWarning, section };
}

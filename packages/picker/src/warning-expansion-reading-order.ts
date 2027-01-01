import type {
  LoadItem,
  LoadScore,
  LoadScoreInput,
  LoadScoreLevel,
} from "../../core/src/load-score.ts";
import {
  checkScoreSettings,
  scoreWithSettings,
  type ScoreSettings,
} from "../../core/src/score-settings.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";
import {
  describeScore,
  type DescribeScoreOptions,
  type ScoreWarning,
} from "./score-warning.ts";
import { confirmationInstruction } from "./warning-confirmation-instructions.ts";

export type LoadedSkillExpansion = {
  readonly itemIndex: number;
  readonly name: string;
  readonly beforeTokens: number;
  readonly expandedTokens: number;
};

export type ReadingOrderComparisonInput = {
  readonly initial: Omit<LoadScoreInput, "multiplier">;
  readonly first: LoadedSkillExpansion;
  readonly second: LoadedSkillExpansion;
  readonly settings: ScoreSettings;
  readonly options: DescribeScoreOptions;
};

export type MeasurementBasis = "free-space" | "total-window" | "unknown";

export type ReadingOrderStep = {
  readonly skill: LoadedSkillExpansion;
  readonly score: LoadScore;
  readonly warning: ScoreWarning;
  readonly confirmationInstruction: string | null;
  readonly crossedBoundary: boolean;
  readonly fromLevel: LoadScoreLevel | null;
  readonly toLevel: LoadScoreLevel | null;
};

export type ReadingOrderBranch = {
  readonly id: "first-then-second" | "second-then-first";
  readonly label: string;
  readonly intermediate: ReadingOrderStep;
  readonly finalScore: LoadScore;
  readonly finalWarning: ScoreWarning;
  readonly finalConfirmationInstruction: string | null;
};

export type ReadingOrderComparisonOutcome =
  | "unknown-capacity"
  | "only-first-crosses"
  | "only-second-crosses"
  | "both-cross"
  | "neither-crosses";

export type ReadingOrderComparison = {
  readonly measurementBasis: MeasurementBasis;
  readonly baselineScore: LoadScore;
  readonly baselineWarning: ScoreWarning;
  readonly baselineConfirmationInstruction: string | null;
  readonly finalScore: LoadScore;
  readonly finalWarning: ScoreWarning;
  readonly finalConfirmationInstruction: string | null;
  readonly orders: readonly [ReadingOrderBranch, ReadingOrderBranch];
  readonly outcome: ReadingOrderComparisonOutcome;
  readonly section: ViewElement;
};

const MEASUREMENT_BASIS_LABELS: Readonly<Record<MeasurementBasis, string>> = {
  "free-space": "free context space",
  "total-window": "total context window",
  unknown: "unknown context capacity",
};

function isCountedItem(item: LoadItem): boolean {
  if (item.inContext !== undefined || item.residentTokens !== undefined) {
    return (
      item.inContext !== false &&
      Boolean(item.loaded || item.resident || item.inContext) &&
      !(item.kind === "tool" && item.definitionInContext === false)
    );
  }
  return (
    Boolean(item.loaded || item.resident) &&
    !(item.kind === "tool" && item.definitionInContext === false)
  );
}

function validateSkillExpansion(
  initial: Omit<LoadScoreInput, "multiplier">,
  expansion: LoadedSkillExpansion,
  role: "first" | "second",
): void {
  if (
    typeof expansion.name !== "string" ||
    expansion.name.trim().length === 0
  ) {
    throw new TypeError(`${role} skill name must be nonempty text`);
  }
  if (
    !Number.isInteger(expansion.itemIndex) ||
    expansion.itemIndex < 0 ||
    expansion.itemIndex >= initial.items.length
  ) {
    throw new RangeError(
      `${role} skill itemIndex must be a valid index into initial.items`,
    );
  }
  const item = initial.items[expansion.itemIndex];
  if (item.kind !== "skill") {
    throw new RangeError(`${role} item must be a skill`);
  }
  if (!isCountedItem(item)) {
    throw new RangeError(`${role} skill must already be loaded in context`);
  }
  if (!Number.isFinite(expansion.beforeTokens) || expansion.beforeTokens < 0) {
    throw new RangeError(
      `${role} skill beforeTokens must be a finite non-negative number`,
    );
  }
  if (
    !Number.isFinite(expansion.expandedTokens) ||
    expansion.expandedTokens < 0
  ) {
    throw new RangeError(
      `${role} skill expandedTokens must be a finite non-negative number`,
    );
  }
  if (expansion.expandedTokens < expansion.beforeTokens) {
    throw new RangeError(
      `${role} skill expandedTokens cannot be less than beforeTokens`,
    );
  }
  if (expansion.beforeTokens !== item.tokens) {
    throw new RangeError(
      `${role} skill beforeTokens must match initial.items[${expansion.itemIndex}].tokens`,
    );
  }
}

function applyExpansions(
  initial: Omit<LoadScoreInput, "multiplier">,
  expansions: readonly LoadedSkillExpansion[],
): Omit<LoadScoreInput, "multiplier"> {
  const byIndex = new Map<number, LoadedSkillExpansion>();
  for (const expansion of expansions) {
    byIndex.set(expansion.itemIndex, expansion);
  }
  return {
    ...initial,
    items: initial.items.map((item, index) => {
      const expansion = byIndex.get(index);
      if (expansion === undefined) return item;
      return {
        ...item,
        tokens: expansion.expandedTokens,
        // Retain the measured resident token count so freeContext + residentTokens stays fixed.
        ...(item.resident && item.residentTokens === undefined
          ? { residentTokens: item.tokens }
          : {}),
      };
    }),
  };
}

function measurementBasisOf(
  initial: Omit<LoadScoreInput, "multiplier">,
): MeasurementBasis {
  if (initial.freeContext !== undefined) return "free-space";
  if (initial.totalContext !== undefined) return "total-window";
  return "unknown";
}

function scoreLine(title: string, warning: ScoreWarning): string {
  const value = warning.level === null ? "unknown" : warning.score;
  return `${title}: ${warning.symbol} ${warning.label} (${value})`;
}

function outcomeSummary(
  outcome: ReadingOrderComparisonOutcome,
  first: LoadedSkillExpansion,
  second: LoadedSkillExpansion,
): string {
  switch (outcome) {
    case "unknown-capacity":
      return "Context capacity is unknown, so boundary crossings cannot be determined for either order.";
    case "only-first-crosses":
      return `Only reading ${first.name} first crosses a warning boundary on the first read.`;
    case "only-second-crosses":
      return `Only reading ${second.name} first crosses a warning boundary on the first read.`;
    case "both-cross":
      return "Both reading orders cross a warning boundary on the first read.";
    case "neither-crosses":
      return "Neither reading order crosses a warning boundary on the first read.";
  }
}

function warningDetails(warning: ScoreWarning): ViewNode[] {
  const nodes: ViewNode[] = [];
  if (warning.message !== null) nodes.push(el("p", {}, warning.message));
  if (warning.note !== null) nodes.push(el("p", {}, warning.note));
  const instruction = confirmationInstruction(warning);
  if (instruction !== null) nodes.push(el("p", {}, instruction));
  return nodes;
}

function buildBranchSection(branch: ReadingOrderBranch): ViewElement {
  const { intermediate } = branch;
  const crossingText =
    intermediate.fromLevel === null || intermediate.toLevel === null
      ? "Boundary crossing cannot be determined."
      : intermediate.crossedBoundary
        ? `Crossed boundary from ${intermediate.fromLevel} to ${intermediate.toLevel}.`
        : "No warning boundary crossed on the first read.";

  return el(
    "section",
    { "aria-label": branch.label },
    el("h3", {}, branch.label),
    el(
      "p",
      {},
      `After reading ${intermediate.skill.name} (${intermediate.skill.beforeTokens} to ${intermediate.skill.expandedTokens} tokens): `,
      scoreLine("Intermediate", intermediate.warning),
    ),
    el("p", {}, crossingText),
    ...warningDetails(intermediate.warning),
  );
}

/**
 * Compares the warning sequence when either of two already loaded skills has
 * its instructions read first. Never mutates inputs or grants confirmation.
 */
export function compareWarningExpansionReadingOrder(
  input: ReadingOrderComparisonInput,
): ReadingOrderComparison {
  const checked = checkScoreSettings(input.settings);
  if (!checked.ok) {
    throw new RangeError(checked.problems.join(" "));
  }
  validateSkillExpansion(input.initial, input.first, "first");
  validateSkillExpansion(input.initial, input.second, "second");
  if (input.first.itemIndex === input.second.itemIndex) {
    throw new RangeError("first and second skills must be distinct items");
  }

  const measurementBasis = measurementBasisOf(input.initial);
  const baselineScore = scoreWithSettings(input.initial, checked.settings);
  const baselineWarning = describeScore(baselineScore, input.options);
  const baselineConfirmationInstruction =
    confirmationInstruction(baselineWarning);

  const firstOnlyScore = scoreWithSettings(
    applyExpansions(input.initial, [input.first]),
    checked.settings,
  );
  const firstOnlyWarning = describeScore(firstOnlyScore, input.options);

  const secondOnlyScore = scoreWithSettings(
    applyExpansions(input.initial, [input.second]),
    checked.settings,
  );
  const secondOnlyWarning = describeScore(secondOnlyScore, input.options);

  const finalScore = scoreWithSettings(
    applyExpansions(input.initial, [input.first, input.second]),
    checked.settings,
  );
  const finalWarning = describeScore(finalScore, input.options);
  const finalConfirmationInstruction = confirmationInstruction(finalWarning);

  const firstCrossed =
    baselineScore.level !== null &&
    firstOnlyScore.level !== null &&
    baselineScore.level !== firstOnlyScore.level;
  const secondCrossed =
    baselineScore.level !== null &&
    secondOnlyScore.level !== null &&
    baselineScore.level !== secondOnlyScore.level;

  const outcome: ReadingOrderComparisonOutcome =
    baselineScore.level === null
      ? "unknown-capacity"
      : firstCrossed && secondCrossed
        ? "both-cross"
        : firstCrossed
          ? "only-first-crosses"
          : secondCrossed
            ? "only-second-crosses"
            : "neither-crosses";

  const firstBranch: ReadingOrderBranch = {
    id: "first-then-second",
    label: `Read ${input.first.name} first, then ${input.second.name}`,
    intermediate: {
      skill: input.first,
      score: firstOnlyScore,
      warning: firstOnlyWarning,
      confirmationInstruction: confirmationInstruction(firstOnlyWarning),
      crossedBoundary: firstCrossed,
      fromLevel: baselineScore.level,
      toLevel: firstOnlyScore.level,
    },
    finalScore,
    finalWarning,
    finalConfirmationInstruction,
  };

  const secondBranch: ReadingOrderBranch = {
    id: "second-then-first",
    label: `Read ${input.second.name} first, then ${input.first.name}`,
    intermediate: {
      skill: input.second,
      score: secondOnlyScore,
      warning: secondOnlyWarning,
      confirmationInstruction: confirmationInstruction(secondOnlyWarning),
      crossedBoundary: secondCrossed,
      fromLevel: baselineScore.level,
      toLevel: secondOnlyScore.level,
    },
    finalScore,
    finalWarning,
    finalConfirmationInstruction,
  };

  const section = el(
    "section",
    { "aria-label": "Instruction reading order comparison" },
    el("h2", {}, "Instruction reading order comparison"),
    el(
      "p",
      {},
      `Measurement basis: ${MEASUREMENT_BASIS_LABELS[measurementBasis]}.`,
    ),
    el("p", {}, scoreLine("Baseline", baselineWarning)),
    ...warningDetails(baselineWarning),
    el("p", {}, outcomeSummary(outcome, input.first, input.second)),
    buildBranchSection(firstBranch),
    buildBranchSection(secondBranch),
    el(
      "section",
      { "aria-label": "Common final result" },
      el("h3", {}, "Common final result"),
      el("p", {}, scoreLine("Final", finalWarning)),
      ...warningDetails(finalWarning),
    ),
  );

  return {
    measurementBasis,
    baselineScore,
    baselineWarning,
    baselineConfirmationInstruction,
    finalScore,
    finalWarning,
    finalConfirmationInstruction,
    orders: [firstBranch, secondBranch],
    outcome,
    section,
  };
}

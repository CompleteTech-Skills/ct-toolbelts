import {
  calculateLoadScore,
  exactLoadScoreRaw,
  type LoadItem,
} from "../../core/src/load-score.ts";
import type { RetentionUncertaintyInput } from "../../core/src/score-retention-uncertainty.ts";
import {
  scoreUncertainLoadSequence,
  type RetentionComparisonOutcome,
} from "../../core/src/score-uncertain-load-sequence.ts";
import {
  el,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";
import {
  describeScore,
  scoreWarningText,
  type DescribeScoreOptions,
  type ScoreWarning,
} from "./score-warning.ts";
import { confirmationInstruction } from "./warning-confirmation-instructions.ts";

export type WarningUncertainStepGroup = {
  readonly name: string;
  readonly items: readonly LoadItem[];
};

export type WarningUncertainStepPreviewInput = {
  readonly initial: RetentionUncertaintyInput;
  readonly groups: readonly WarningUncertainStepGroup[];
  readonly options: DescribeScoreOptions;
};

export type UncertainWarningStepStatus =
  "already-differs" | "differs-at-step" | "agrees" | "unknown-context";

export type UncertainWarningStepOutcome = {
  readonly step: number;
  readonly name: string | null;
  readonly outcome: RetentionComparisonOutcome;
  readonly levelsDiffer: boolean;
  readonly noneRetained: ScoreWarning;
  readonly allRetained: ScoreWarning;
};

export type WarningUncertainStepPreview = {
  readonly status: UncertainWarningStepStatus;
  readonly firstDisagreementStep: number | null;
  readonly hasUnknownContext: boolean;
  /** The levels agreed after the first difference, even if they later split again. */
  readonly convergedLater: boolean;
  /** All selected items, including tools whose definitions are hidden. */
  readonly uncertainItemCount: number;
  /** Numeric total excluding hidden tools. The summary qualifies any rounding. */
  readonly uncertainTokens: number;
  readonly initial: UncertainWarningStepOutcome;
  readonly steps: readonly UncertainWarningStepOutcome[];
  readonly firstDisagreement: UncertainWarningStepOutcome | null;
  readonly final: UncertainWarningStepOutcome;
  readonly uncertainSummary: string;
  readonly explanation: string;
  readonly section: ViewElement;
  readonly view: PickerView;
};

const INFORMATIONAL_NOTE =
  "This preview is informational only. It does not confirm a warning or initiate a load.";

const numberFormat = new Intl.NumberFormat("en", {
  maximumSignificantDigits: 17,
});

// Core spreads items when changing retention, so materialize inherited and
// non-enumerable fields before comparing outcomes or summarizing the selection.
function snapshotItems(items: readonly LoadItem[], path: string): LoadItem[] {
  return items.map((item, index) => {
    if (item === undefined) {
      throw new TypeError(`${path}[${index}] is missing`);
    }
    return {
      kind: item.kind,
      tokens: item.tokens,
      loaded: item.loaded,
      definitionInContext: item.definitionInContext,
      inContext: item.inContext,
      resident: item.resident,
      residentTokens: item.residentTokens,
    };
  });
}

function snapshotInput({
  initial,
  groups,
  options,
}: WarningUncertainStepPreviewInput): WarningUncertainStepPreviewInput {
  return {
    initial: {
      items: snapshotItems(initial.items, "initial.items"),
      totalContext: initial.totalContext,
      freeContext: initial.freeContext,
      residentTokens: initial.residentTokens,
      residentCount: initial.residentCount,
      multiplier: initial.multiplier,
      uncertainItemIndexes: [...(initial.uncertainItemIndexes ?? [])],
    },
    groups: Array.from(groups, (group, index) => {
      if (group === undefined) {
        throw new TypeError(`groups[${index}] is missing`);
      }
      const name = group.name;
      if (typeof name !== "string" || !name.trim()) {
        throw new TypeError("Each group name must be nonempty text");
      }
      return { name, items: snapshotItems(group.items, `groups[${index}]`) };
    }),
    options: {
      estimate: options.estimate,
      personPresent: options.personPresent,
      usageBasis: options.usageBasis,
      contextBasis: options.contextBasis,
      usageEstimate: options.usageEstimate,
      contextEstimate: options.contextEstimate,
    },
  };
}

function formatOutcome(warning: ScoreWarning): string {
  const score = warning.level === null ? "unknown" : warning.score;
  return `${score} (${warning.symbol} ${warning.label})`;
}

function formatRetainedTokens(
  items: readonly LoadItem[],
  tokens: number,
): string {
  const printed = numberFormat.format(tokens);
  const label = `${printed} ${tokens === 1 ? "token" : "tokens"}`;

  // With capacity 100 and unit weight, twice the exact score is the item
  // count plus the decimal token sum, independent of the session's capacity.
  const raw = exactLoadScoreRaw({ items, totalContext: 100, multiplier: 1 });
  if (raw === null) return `about ${label}`;
  const numerator = 2n * raw.numerator - BigInt(items.length) * raw.denominator;

  // Compare against the printed digits before either side loses precision.
  const [whole, fraction = ""] = printed.replaceAll(",", "").split(".");
  const exact = numerator * 10n ** BigInt(fraction.length);
  const shown = BigInt(whole + fraction) * raw.denominator;
  if (exact < shown) return `just under ${label}`;
  if (exact > shown) return `just over ${label}`;
  return label;
}

function summarizeUncertainItems(input: RetentionUncertaintyInput): {
  count: number;
  tokens: number;
  summary: string;
} {
  const indexes = input.uncertainItemIndexes ?? [];
  if (indexes.length === 0) {
    return {
      count: 0,
      tokens: 0,
      summary: "No previously unloaded items are marked uncertain.",
    };
  }

  let skillCount = 0;
  let toolCount = 0;
  let hiddenToolCount = 0;
  const retained: LoadItem[] = [];

  for (const index of indexes) {
    const item = input.items[index];
    if (item.kind === "tool" && item.definitionInContext === false) {
      hiddenToolCount += 1;
      continue;
    }
    retained.push({ ...item, inContext: true });
    if (item.kind === "skill") skillCount += 1;
    else toolCount += 1;
  }

  // Sum just the selected items with the same decimal arithmetic as the scores.
  const tokens = calculateLoadScore({ items: retained }).tokensUsed;
  const parts: string[] = [];
  const count = retained.length;
  if (count > 0) {
    const kinds: string[] = [];
    if (skillCount > 0) {
      kinds.push(`${skillCount} ${skillCount === 1 ? "skill" : "skills"}`);
    }
    if (toolCount > 0) {
      kinds.push(`${toolCount} ${toolCount === 1 ? "tool" : "tools"}`);
    }

    const noun =
      count === 1
        ? `1 previously unloaded ${skillCount === 1 ? "skill" : "tool"}`
        : `${count} previously unloaded items (${kinds.join(" and ")})`;
    const tokenText = formatRetainedTokens(retained, tokens);
    parts.push(`${noun} (${tokenText}) may remain in context.`);
  }
  if (hiddenToolCount > 0) {
    parts.push(
      hiddenToolCount === 1
        ? "1 previously unloaded tool definition is not in context and adds no tokens to either score."
        : `${hiddenToolCount} previously unloaded tool definitions are not in context and add no tokens to either score.`,
    );
  }

  return { count: indexes.length, tokens, summary: parts.join(" ") };
}

function buildStatus(
  firstDisagreementStep: number | null,
  hasUnknownContext: boolean,
): UncertainWarningStepStatus {
  if (firstDisagreementStep === 0) return "already-differs";
  if (firstDisagreementStep !== null) return "differs-at-step";
  if (hasUnknownContext) return "unknown-context";
  return "agrees";
}

function buildExplanation(
  status: UncertainWarningStepStatus,
  firstDisagreement: UncertainWarningStepOutcome | null,
  firstConvergence: UncertainWarningStepOutcome | undefined,
  final: UncertainWarningStepOutcome,
): string {
  if (firstDisagreement === null) {
    return status === "unknown-context"
      ? "Warning levels cannot be compared across the proposed load."
      : "No warning level difference across the proposed load.";
  }

  const base =
    firstDisagreement.step === 0
      ? "The warning level difference is already present before the proposal (step 0)."
      : `First different warning introduced at step ${firstDisagreement.step} (${firstDisagreement.name}).`;
  if (!firstConvergence) return base;

  const convergence = `The warning levels converge at step ${firstConvergence.step} (${firstConvergence.noneRetained.label}).`;
  const finalSplit =
    final.outcome === "disagree"
      ? ` The final warning levels differ again at step ${final.step}.`
      : "";
  return `${base} ${convergence}${finalSplit}`;
}

function confirmationNote(outcome: UncertainWarningStepOutcome): string | null {
  const noneNote = confirmationInstruction(outcome.noneRetained);
  const allNote = confirmationInstruction(outcome.allRetained);
  if (noneNote === null && allNote === null) return null;
  if (noneNote === allNote) return noneNote;
  const parts: string[] = [];
  if (noneNote !== null) parts.push(`If none remain: ${noneNote}`);
  if (allNote !== null) parts.push(`If all remain: ${allNote}`);
  return parts.join(" ");
}

function renderOutcomePair(
  heading: string,
  outcome: UncertainWarningStepOutcome,
): ViewElement {
  const items: ViewNode[] = [
    el("li", {}, "If none remain: ", formatOutcome(outcome.noneRetained)),
    el("li", {}, "If all remain: ", formatOutcome(outcome.allRetained)),
  ];
  const children: ViewNode[] = [el("h3", {}, heading), el("ul", {}, ...items)];

  const messages = new Set<string>();
  for (const warning of [outcome.noneRetained, outcome.allRetained]) {
    if (warning.message !== null) messages.add(warning.message);
  }
  for (const message of messages) {
    children.push(el("p", {}, message));
  }

  const confirmText = confirmationNote(outcome);
  if (confirmText !== null) {
    children.push(el("p", {}, confirmText));
  }

  return el("div", {}, ...children);
}

function buildAnnouncement(
  explanation: string,
  focus: UncertainWarningStepOutcome,
  final: UncertainWarningStepOutcome,
  uncertainSummary: string,
): string {
  const parts = [explanation, uncertainSummary];
  const confirmationChanged =
    focus.noneRetained.confirm !== final.noneRetained.confirm ||
    focus.allRetained.confirm !== final.allRetained.confirm;
  for (const outcome of confirmationChanged ? [focus, final] : [focus]) {
    parts.push(
      `Scores at step ${outcome.step}.`,
      `If none remain: ${formatOutcome(outcome.noneRetained)}.`,
      `If all remain: ${formatOutcome(outcome.allRetained)}.`,
    );
    const confirmText = confirmationNote(outcome);
    if (confirmText !== null) parts.push(confirmText);
  }
  const note = focus.allRetained.note ?? focus.noneRetained.note;
  if (note !== null) parts.push(note);
  return parts.join(" ");
}

function buildSection(
  title: string,
  status: UncertainWarningStepStatus,
  explanation: string,
  uncertainSummary: string,
  initial: UncertainWarningStepOutcome,
  firstDisagreement: UncertainWarningStepOutcome | null,
  final: UncertainWarningStepOutcome,
): ViewElement {
  const body: ViewNode[] = [
    el("h2", {}, title),
    el("p", {}, el("strong", {}, explanation)),
    el("p", {}, uncertainSummary),
  ];

  body.push(renderOutcomePair("Before proposal (step 0)", initial));

  if (status === "differs-at-step" && firstDisagreement !== null) {
    body.push(
      renderOutcomePair(
        `First difference at step ${firstDisagreement.step} (${firstDisagreement.name})`,
        firstDisagreement,
      ),
    );
  }

  if (final.step !== 0 && final.step !== firstDisagreement?.step) {
    body.push(
      renderOutcomePair(`Final proposed step (step ${final.step})`, final),
    );
  }

  const notes = new Set<string>();
  for (const warning of [
    final.noneRetained,
    final.allRetained,
    initial.noneRetained,
    initial.allRetained,
  ]) {
    if (warning.note !== null) notes.add(warning.note);
  }
  for (const note of notes) {
    body.push(el("p", {}, note));
  }

  body.push(el("p", {}, INFORMATIONAL_NOTE));

  if (
    status === "unknown-context" &&
    initial.noneRetained.note === null &&
    initial.allRetained.note === null
  ) {
    body.push(el("p", {}, scoreWarningText(initial.noneRetained)));
  }

  return el("section", { "aria-label": title }, ...body);
}

/**
 * Previews which step in a proposed load could first produce a different
 * warning level when previously unloaded items may remain in context.
 * Informational only: never confirms a warning or initiates a load.
 */
export function previewUncertainWarningStep(
  input: WarningUncertainStepPreviewInput,
): WarningUncertainStepPreview {
  const { initial, groups, options } = snapshotInput(input);
  const sequence = scoreUncertainLoadSequence({
    initial,
    groups: groups.map((group) => group.items),
  });

  const initialOutcome: UncertainWarningStepOutcome = Object.freeze({
    step: 0,
    name: null,
    outcome: sequence.initial.outcome,
    levelsDiffer: sequence.initial.levelsDiffer,
    noneRetained: Object.freeze(
      describeScore(sequence.initial.noneRetained, options),
    ),
    allRetained: Object.freeze(
      describeScore(sequence.initial.allRetained, options),
    ),
  });

  const steps: UncertainWarningStepOutcome[] = sequence.steps.map((entry) =>
    Object.freeze({
      step: entry.step,
      name: groups[entry.step - 1].name,
      outcome: entry.comparison.outcome,
      levelsDiffer: entry.comparison.levelsDiffer,
      noneRetained: Object.freeze(
        describeScore(entry.comparison.noneRetained, options),
      ),
      allRetained: Object.freeze(
        describeScore(entry.comparison.allRetained, options),
      ),
    }),
  );

  const firstDisagreement =
    sequence.firstDisagreementStep === null
      ? null
      : sequence.firstDisagreementStep === 0
        ? initialOutcome
        : steps[sequence.firstDisagreementStep - 1];

  const final = steps.at(-1) ?? initialOutcome;
  const status = buildStatus(
    sequence.firstDisagreementStep,
    sequence.hasUnknownContext,
  );
  const firstConvergence =
    firstDisagreement === null
      ? undefined
      : steps.find(
          (step) =>
            step.step > firstDisagreement.step && step.outcome === "agree",
        );

  const uncertain = summarizeUncertainItems(initial);
  const explanation = buildExplanation(
    status,
    firstDisagreement,
    firstConvergence,
    final,
  );

  const title = "Uncertain retention step preview";
  const section = buildSection(
    title,
    status,
    explanation,
    uncertain.summary,
    initialOutcome,
    firstDisagreement,
    final,
  );

  const focus = firstDisagreement ?? final;
  const announcement = buildAnnouncement(
    explanation,
    focus,
    final,
    uncertain.summary,
  );
  const view: PickerView = {
    title,
    body: [section],
    announcement,
  };

  return Object.freeze({
    status,
    firstDisagreementStep: sequence.firstDisagreementStep,
    hasUnknownContext: sequence.hasUnknownContext,
    convergedLater: firstConvergence !== undefined,
    uncertainItemCount: uncertain.count,
    uncertainTokens: uncertain.tokens,
    initial: initialOutcome,
    steps: Object.freeze(steps),
    firstDisagreement,
    final,
    uncertainSummary: uncertain.summary,
    explanation,
    section,
    view,
  });
}

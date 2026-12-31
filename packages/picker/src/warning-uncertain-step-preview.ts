import type { LoadItem } from "../../core/src/load-score.ts";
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
  readonly convergedLater: boolean;
  readonly uncertainItemCount: number;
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

const numberFormat = new Intl.NumberFormat("en");

function formatOutcome(warning: ScoreWarning): string {
  const score = warning.level === null ? "unknown" : warning.score;
  return `${score} (${warning.symbol} ${warning.label})`;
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
  let tokens = 0;

  for (const index of indexes) {
    const item = input.items[index];
    tokens += item.tokens;
    if (item.kind === "skill") {
      skillCount += 1;
    } else {
      toolCount += 1;
      if (item.definitionInContext === false) {
        hiddenToolCount += 1;
      }
    }
  }

  const kinds: string[] = [];
  if (skillCount > 0) {
    kinds.push(`${skillCount} ${skillCount === 1 ? "skill" : "skills"}`);
  }
  if (toolCount > 0) {
    kinds.push(`${toolCount} ${toolCount === 1 ? "tool" : "tools"}`);
  }

  const noun =
    indexes.length === 1
      ? `1 previously unloaded ${skillCount === 1 ? "skill" : "tool"}`
      : `${indexes.length} previously unloaded items (${kinds.join(" and ")})`;
  const tokenText =
    tokens === 1 ? "1 token" : `${numberFormat.format(tokens)} tokens`;
  const hiddenText =
    hiddenToolCount > 0
      ? hiddenToolCount === 1
        ? " For 1 tool, its definition is not in context, so it does not change the score while hidden."
        : ` For ${hiddenToolCount} tools, the definition is not in context, so they do not change the score while hidden.`
      : "";

  return {
    count: indexes.length,
    tokens,
    summary: `${noun} (${tokenText}) may remain in context.${hiddenText}`,
  };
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
  final: UncertainWarningStepOutcome,
  convergedLater: boolean,
): string {
  switch (status) {
    case "already-differs": {
      const base =
        "The warning level difference is already present before the proposal (step 0).";
      if (convergedLater) {
        return `${base} Both outcomes later converge at ${formatOutcome(final.noneRetained)} by the final step.`;
      }
      return base;
    }
    case "differs-at-step": {
      const step = firstDisagreement!;
      const label =
        step.name === null
          ? `step ${step.step}`
          : `step ${step.step} (${step.name})`;
      const base = `First different warning introduced at ${label}.`;
      if (convergedLater) {
        return `${base} Both outcomes later converge at ${formatOutcome(final.noneRetained)} by the final step.`;
      }
      return base;
    }
    case "unknown-context":
      return "Context capacity is unknown, so warning levels cannot be compared across the proposed load.";
    case "agrees":
      return "No warning level difference across the proposed load.";
  }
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
  uncertainSummary: string,
): string {
  const parts: string[] = [
    explanation,
    uncertainSummary,
    `If none remain: ${formatOutcome(focus.noneRetained)}.`,
    `If all remain: ${formatOutcome(focus.allRetained)}.`,
  ];
  const confirmText = confirmationNote(focus);
  if (confirmText !== null) parts.push(confirmText);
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
export function previewUncertainWarningStep({
  initial,
  groups,
  options,
}: WarningUncertainStepPreviewInput): WarningUncertainStepPreview {
  const sequenceGroups: (readonly LoadItem[])[] = [];
  for (let index = 0; index < groups.length; index += 1) {
    if (!(index in groups) || groups[index] === undefined) {
      throw new TypeError(`groups[${index}] is missing`);
    }
    const group = groups[index];
    if (typeof group.name !== "string" || !group.name.trim()) {
      throw new TypeError("Each group name must be nonempty text");
    }
    sequenceGroups.push(group.items);
  }

  const sequence = scoreUncertainLoadSequence({
    initial,
    groups: sequenceGroups,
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
  const convergedLater =
    sequence.firstDisagreementStep !== null &&
    final.step > sequence.firstDisagreementStep &&
    final.outcome === "agree";

  const uncertain = summarizeUncertainItems(initial);
  const explanation = buildExplanation(
    status,
    firstDisagreement,
    final,
    convergedLater,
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
  const announcement = buildAnnouncement(explanation, focus, uncertain.summary);
  const view: PickerView = {
    title,
    body: [section],
    announcement,
  };

  return Object.freeze({
    status,
    firstDisagreementStep: sequence.firstDisagreementStep,
    hasUnknownContext: sequence.hasUnknownContext,
    convergedLater,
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

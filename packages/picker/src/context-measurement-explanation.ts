import {
  toLoadScoreInput,
  type AvailableContext,
  type ContextItem,
  type ContextState,
} from "../../core/src/available-context.ts";
import {
  calculateLoadScore,
  calculateResidentTokenTotal,
} from "../../core/src/load-score.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type ResidentItemExplanationStatus =
  "unchanged" | "expanded" | "removed";

export type ResidentItemExplanation = {
  readonly id: string;
  readonly kind: ContextItem["kind"];
  readonly tokensAtMeasurement: number;
  readonly currentTokens: number | null;
  readonly status: ResidentItemExplanationStatus;
  readonly expansionDelta: number;
};

export type ContextMeasurementExplanation = {
  readonly basis: AvailableContext["basis"];
  readonly basisLabel: string;
  readonly estimate: boolean;
  readonly reportedFreeSpace: number | null;
  readonly residentTokensAtMeasurement: number | null;
  readonly contextCapacity: number | null;
  readonly currentTokensUsed: number;
  readonly itemCount: number;
  readonly scoreDisplay: string;
  readonly residentItems: readonly ResidentItemExplanation[];
  readonly hasExpansionAfterMeasurement: boolean;
  readonly summary: string;
  readonly notes: readonly string[];
};

function formatTokens(value: number): string {
  return value.toLocaleString("en-US");
}

function basisLabelFor(available: AvailableContext): string {
  if (available.basis === "free-space") {
    return "Mid-session measurement";
  }
  if (available.basis === "user-setting") {
    return "User-supplied estimate";
  }
  if (available.basis === "unknown") {
    return "Unknown size";
  }
  return available.estimate
    ? "Mid-session total window (estimate)"
    : "Start-of-session total window";
}

function buildResidentBreakdown(
  state: ContextState,
): readonly ResidentItemExplanation[] {
  const measurement = state.measurement;
  if (measurement === undefined) return [];

  const currentById = new Map(state.items.map((item) => [item.id, item]));
  return measurement.residentItems.map((measured) => {
    const current = currentById.get(measured.id);
    if (current === undefined) {
      return {
        id: measured.id,
        kind: measured.kind,
        tokensAtMeasurement: measured.tokens,
        currentTokens: null,
        status: "removed",
        expansionDelta: 0,
      };
    }
    const expanded = current.tokens > measured.tokens;
    return {
      id: measured.id,
      kind: measured.kind,
      tokensAtMeasurement: measured.tokens,
      currentTokens: current.tokens,
      status: expanded ? "expanded" : "unchanged",
      expansionDelta: expanded ? current.tokens - measured.tokens : 0,
    };
  });
}

function buildSummary(
  available: AvailableContext,
  reportedFreeSpace: number | null,
  residentTokensAtMeasurement: number | null,
  contextCapacity: number | null,
): string {
  if (
    reportedFreeSpace !== null &&
    residentTokensAtMeasurement !== null &&
    contextCapacity !== null
  ) {
    return `Capacity is ${formatTokens(reportedFreeSpace)} + ${formatTokens(residentTokensAtMeasurement)} = ${formatTokens(contextCapacity)} tokens (reported free space plus resident items counted at measurement).`;
  }
  if (available.basis === "total-window" && contextCapacity !== null) {
    return available.estimate
      ? `Capacity is ${formatTokens(contextCapacity)} tokens from the reported total window. Because this is mid-session with no free-space report, this is an estimate.`
      : `Capacity is ${formatTokens(contextCapacity)} tokens from the model's total window at the start of the session.`;
  }
  if (available.basis === "user-setting" && contextCapacity !== null) {
    return `Capacity is ${formatTokens(contextCapacity)} tokens from your saved setting (estimate).`;
  }
  return "Context capacity is unknown because neither the agent nor a user setting provided a size.";
}

function buildNotes(
  state: ContextState,
  reportedFreeSpace: number | null,
  residentTokensAtMeasurement: number | null,
  contextCapacity: number | null,
  residentItems: readonly ResidentItemExplanation[],
): readonly string[] {
  const notes: string[] = [];

  if (state.available.estimate) {
    notes.push(
      "Estimate: the denominator is not a direct free-space measurement.",
    );
  }

  if (reportedFreeSpace === 0) {
    if (
      residentTokensAtMeasurement !== null &&
      residentTokensAtMeasurement > 0
    ) {
      notes.push(
        "The agent reported 0 tokens of free space. Adding back resident items measured at that point keeps capacity above zero so the score can still be calculated.",
      );
    } else {
      notes.push(
        "The agent reported 0 tokens of free space and no resident items were present at measurement, so capacity is 0 tokens and the score is unknown.",
      );
    }
  }

  if (residentItems.some((item) => item.status === "expanded")) {
    notes.push(
      "Expanding a skill or tool after measurement increases current cost without rewriting the resident amount already counted at measurement. A new measurement is needed to update the denominator.",
    );
  }

  if (residentItems.some((item) => item.status === "removed")) {
    notes.push(
      "Items removed from current cost after measurement stay in the measured resident total so the denominator still reflects the space those items occupied when free space was reported.",
    );
  }

  if (contextCapacity === null) {
    notes.push(
      "No capacity is invented from chat history when reports and user settings are missing.",
    );
  } else {
    notes.push(
      "This view is read-only: it does not collect measurements, edit settings, or invent capacity from chat history.",
    );
  }

  return notes;
}

/**
 * Derive a read-only explanation of the denominator used by the current load score.
 * Reuses `toLoadScoreInput`, `calculateResidentTokenTotal`, and `calculateLoadScore`
 * without collecting measurements or mutating settings.
 */
export function explainContextMeasurement(
  state: ContextState,
): ContextMeasurementExplanation {
  const scoreInput = toLoadScoreInput(state);
  const score = calculateLoadScore(scoreInput);
  const reportedFreeSpace = state.measurement?.freeSpace ?? null;
  const residentTokensAtMeasurement =
    state.measurement === undefined
      ? null
      : calculateResidentTokenTotal(scoreInput);
  const residentItems = buildResidentBreakdown(state);
  const hasExpansionAfterMeasurement = residentItems.some(
    (item) => item.status === "expanded",
  );

  return {
    basis: state.available.basis,
    basisLabel: basisLabelFor(state.available),
    estimate: state.available.estimate,
    reportedFreeSpace,
    residentTokensAtMeasurement,
    contextCapacity: score.contextCapacity,
    currentTokensUsed: score.tokensUsed,
    itemCount: score.itemCount,
    scoreDisplay: score.display,
    residentItems,
    hasExpansionAfterMeasurement,
    summary: buildSummary(
      state.available,
      reportedFreeSpace,
      residentTokensAtMeasurement,
      score.contextCapacity,
    ),
    notes: buildNotes(
      state,
      reportedFreeSpace,
      residentTokensAtMeasurement,
      score.contextCapacity,
      residentItems,
    ),
  };
}

function statusDescription(item: ResidentItemExplanation): string {
  if (item.status === "removed") {
    return "Removed from current cost; still counted at measured size";
  }
  if (item.status === "expanded") {
    return `Expanded after measurement (+${formatTokens(item.expansionDelta)} tokens in current cost)`;
  }
  return "Unchanged since measurement";
}

/** Render the read-only picker detail view explaining the current score denominator. */
export function contextMeasurementExplanationView(
  state: ContextState,
): PickerView {
  const explanation = explainContextMeasurement(state);
  const capacityText =
    explanation.contextCapacity === null
      ? "Unknown"
      : `${formatTokens(explanation.contextCapacity)} tokens`;

  const details: ViewNode[] = [
    el("dt", {}, "Source"),
    el(
      "dd",
      {},
      explanation.basisLabel,
      ...(explanation.estimate ? [" — Estimate"] : []),
    ),
    el("dt", {}, "Capacity (denominator)"),
    el("dd", {}, capacityText),
    el("dt", {}, "Current cost"),
    el(
      "dd",
      {},
      `${formatTokens(explanation.currentTokensUsed)} tokens across ${explanation.itemCount} item${explanation.itemCount === 1 ? "" : "s"}`,
    ),
    el("dt", {}, "Current score"),
    el("dd", {}, explanation.scoreDisplay),
  ];

  if (
    explanation.reportedFreeSpace !== null &&
    explanation.residentTokensAtMeasurement !== null &&
    explanation.contextCapacity !== null
  ) {
    details.push(
      el("dt", {}, "Reported free space"),
      el("dd", {}, `${formatTokens(explanation.reportedFreeSpace)} tokens`),
      el("dt", {}, "Resident amount added back"),
      el(
        "dd",
        {},
        `${formatTokens(explanation.residentTokensAtMeasurement)} tokens`,
      ),
      el("dt", {}, "Calculation"),
      el(
        "dd",
        {},
        `${formatTokens(explanation.reportedFreeSpace)} + ${formatTokens(explanation.residentTokensAtMeasurement)} = ${formatTokens(explanation.contextCapacity)} tokens`,
      ),
    );
  }

  const body: ViewNode[] = [
    el("p", {}, explanation.summary),
    el("dl", {}, ...details),
  ];

  if (explanation.residentItems.length > 0) {
    body.push(
      el("h2", {}, "Resident items at measurement"),
      el(
        "table",
        { "aria-label": "Resident items at measurement" },
        el(
          "thead",
          {},
          el(
            "tr",
            {},
            el("th", {}, "Item"),
            el("th", {}, "Kind"),
            el("th", {}, "At measurement"),
            el("th", {}, "Current cost"),
            el("th", {}, "Status"),
          ),
        ),
        el(
          "tbody",
          {},
          ...explanation.residentItems.map((item) =>
            el(
              "tr",
              {},
              el("td", {}, el("code", {}, item.id)),
              el("td", {}, item.kind),
              el("td", {}, `${formatTokens(item.tokensAtMeasurement)} tokens`),
              el(
                "td",
                {},
                item.currentTokens === null
                  ? "0 tokens"
                  : `${formatTokens(item.currentTokens)} tokens`,
              ),
              el("td", {}, statusDescription(item)),
            ),
          ),
        ),
      ),
    );
  }

  if (explanation.notes.length > 0) {
    body.push(
      el("h2", {}, "Notes"),
      el("ul", {}, ...explanation.notes.map((note) => el("li", {}, note))),
    );
  }

  return {
    title: "Context capacity details",
    body,
    announcement: null,
  };
}

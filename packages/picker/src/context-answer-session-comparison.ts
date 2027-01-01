import type { ContextPromptState } from "./context-prompt-flow.ts";
import {
  explainContextMeasurement,
  type ContextMeasurementExplanation,
} from "./context-measurement-explanation.ts";
import { el, type ViewNode } from "./picker-view.ts";

export type ContextAnswerSession = {
  readonly name: string;
  readonly capacity: number | null;
  readonly capacitySource: string;
  readonly availableSpace: string;
  readonly measurementSource: string;
  readonly measurement: ContextMeasurementExplanation;
};

export type ContextAnswerSessionComparison = {
  readonly key: Readonly<ContextPromptState["key"]>;
  readonly savedAnswer: string;
  readonly sessions: readonly [ContextAnswerSession, ContextAnswerSession];
  readonly note: string;
};

function formatTokens(tokens: number): string {
  return `${tokens.toLocaleString("en-US")} tokens`;
}

function savedAnswerText(state: ContextPromptState): string {
  if (state.saved.state === "set") {
    return `${formatTokens(state.saved.tokens)} (saved answer)`;
  }
  if (state.saved.state === "skipped") return "Skipped";
  return "No saved answer";
}

function capacitySource(state: ContextPromptState): string {
  switch (state.context.available.basis) {
    case "free-space":
      return "Reported free space plus resident items counted at measurement";
    case "total-window":
      return state.estimate
        ? "Reported total window (estimated mid-session capacity)"
        : "Reported total window at session start";
    case "user-setting":
      return "Saved answer (estimated capacity)";
    case "unknown":
      return "Unknown; no capacity source";
  }
}

function measurementSource(state: ContextPromptState): string {
  if (state.context.measurement !== undefined) {
    return "Agent-reported free space, with resident items at measurement";
  }
  if (state.report.totalWindow !== null) {
    return state.estimate
      ? "Agent-reported total window; free space estimated from session usage"
      : "Agent-reported total window at session start";
  }
  if (state.saved.state === "set")
    return "Saved user estimate; no agent measurement";
  return "No agent measurement";
}

function session(
  name: string,
  state: ContextPromptState,
): ContextAnswerSession {
  return Object.freeze({
    name,
    capacity: state.context.available.tokens,
    capacitySource: capacitySource(state),
    availableSpace: state.freeSpaceLabel,
    measurementSource: measurementSource(state),
    measurement: explainContextMeasurement(state.context),
  });
}

/** Build a read-only comparison of two session snapshots for one saved key. */
export function compareContextAnswerSessions(
  first: ContextPromptState,
  second: ContextPromptState,
): ContextAnswerSessionComparison {
  if (
    first.key.agent !== second.key.agent ||
    first.key.model !== second.key.model
  ) {
    throw new Error("Context sessions must use the same agent and model key.");
  }
  if (
    first.saved.state !== second.saved.state ||
    (first.saved.state === "set" &&
      second.saved.state === "set" &&
      first.saved.tokens !== second.saved.tokens)
  ) {
    throw new Error("Context sessions must share the same saved answer.");
  }

  return Object.freeze({
    key: Object.freeze({ ...first.key }),
    savedAnswer: savedAnswerText(first),
    sessions: Object.freeze([
      session("Session 1", first),
      session("Session 2", second),
    ]) as unknown as readonly [ContextAnswerSession, ContextAnswerSession],
    note: "Available space belongs to each session's own report and usage history. Editing the shared saved answer does not change either session's reported measurements.",
  });
}

/** Render the comparison without forms, actions, settings writes, or adapters. */
export function contextAnswerSessionComparisonNodes(
  comparison: ContextAnswerSessionComparison,
): readonly ViewNode[] {
  return Object.freeze([
    el(
      "section",
      { "aria-label": "Context answer session comparison" },
      el(
        "p",
        {},
        `Shared saved answer for ${comparison.key.agent} / ${comparison.key.model}: ${comparison.savedAnswer}.`,
      ),
      ...comparison.sessions.map((entry) =>
        el(
          "div",
          { "aria-label": entry.name },
          el("h2", {}, entry.name),
          el(
            "p",
            {},
            `Capacity: ${entry.capacity === null ? "Unknown" : `${formatTokens(entry.capacity)}${entry.measurement.estimate ? " (estimate)" : ""}`}.`,
          ),
          el("p", {}, `Capacity source: ${entry.capacitySource}.`),
          el("p", {}, `Available space: ${entry.availableSpace}.`),
          el("p", {}, `Measurement source: ${entry.measurementSource}.`),
          el("p", {}, entry.measurement.summary),
        ),
      ),
      el("p", {}, comparison.note),
    ),
  ]);
}
